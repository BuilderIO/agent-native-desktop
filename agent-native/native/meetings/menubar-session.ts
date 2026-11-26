import { readMeetingCalendarSnapshot, openCalendarMeetingNote } from "./calendar-source.ts";
import { calendarSignature } from "./detection.ts";
import {
  readMeetingIdentity,
  MeetingIdentityRefusedError,
  MeetingIdentityRevokedError,
} from "./identity.ts";
import type { MenuBarEvent, MeetingMenuState } from "./menubar.ts";
import type { VoiceSession } from "../dictation/flow.ts";

const IDENTITY_REFUSALS_BEFORE_REVOKE = 3;
const alwaysCurrent = () => true;
const isConfirmedRevocation = (error: unknown): boolean =>
  error instanceof MeetingIdentityRevokedError && !(error instanceof MeetingIdentityRefusedError);

type Snapshot = Awaited<ReturnType<typeof readMeetingCalendarSnapshot>>;
export function createMeetingMenuSession<S extends VoiceSession>(options: {
  origin: string;
  session(): S;
  now?(): number;
  identity?(session: S, signal?: AbortSignal): Promise<string>;
  readCalendar?: (
    options: Parameters<typeof readMeetingCalendarSnapshot<S>>[0],
  ) => Promise<Snapshot>;
  detection: {
    permission(): Promise<"granted" | "unknown" | "denied">;
    enable(): Promise<void>;
    revoke(): Promise<void>;
    updateCalendar(events: Record<string, unknown>[]): Promise<void>;
    isEnabled?(): boolean;
  };
  publish(state: MeetingMenuState): void;
  openNote(id: string): void;
  blockNewNote?(): boolean;
  startRecordingNote?(id: string, event?: MenuBarEvent, isCurrent?: () => boolean): Promise<void>;
  joinMeeting?(url: string): Promise<void>;
  requestPermissions?(): Promise<void>;
  newNoteTitle?: string;
  onError(error: Error): void;
}) {
  let generation = 0,
    disposed = false;
  let owner: { session: S; identity: string; generation: number } | undefined;
  let snapshot: Snapshot | undefined;
  let state: MeetingMenuState = { phase: "loading", events: [] };
  let refreshing: Promise<void> | undefined;
  let revoke: Promise<void> = Promise.resolve();
  let abort: AbortController | undefined;
  let timer: ReturnType<typeof setInterval> | undefined;
  let detectionEnabled = false;
  let permissionAsked = false;
  let identityRefusals = 0;
  let opening: Promise<void> | undefined;
  let creating: { title: string; isCurrent: () => boolean; work: Promise<void> } | undefined;
  let retryNote: { run: NonNullable<typeof owner>; id: string; title: string } | undefined;
  let detectionQueue: Promise<void> = Promise.resolve();
  const queueDetection = <T>(action: () => Promise<T>): Promise<T> => {
    const work = detectionQueue.then(action);
    detectionQueue = work.then(
      () => {},
      () => {},
    );
    return work;
  };
  const identity = async (session: S, signal?: AbortSignal): Promise<string> => {
    const controller = new AbortController();
    const combined = signal ? AbortSignal.any([signal, controller.signal]) : controller.signal;
    const timeout = setTimeout(
      () => controller.abort(new DOMException("Meeting identity timed out", "TimeoutError")),
      15000,
    );
    timeout.unref();
    let detach = () => {};
    try {
      return await Promise.race([
        (
          options.identity ??
          ((value: S, abort?: AbortSignal) => readMeetingIdentity(value, options.origin, abort))
        )(session, combined),
        new Promise<never>((_resolve, reject) => {
          const aborted = () => reject(new Error("Meeting identity unavailable"));
          if (combined.aborted) {
            aborted();
            return;
          }
          combined.addEventListener("abort", aborted, { once: true });
          detach = () => combined.removeEventListener("abort", aborted);
        }),
      ]);
    } finally {
      clearTimeout(timeout);
      detach();
    }
  };
  const publish = (next: MeetingMenuState) => {
    if (disposed) return;
    state = next;
    options.publish(next);
  };
  const valid = async (run = owner) => {
    if (
      !run ||
      disposed ||
      run !== owner ||
      run.generation !== generation ||
      options.session() !== run.session
    )
      throw new MeetingIdentityRevokedError();
    const current = await identity(run.session);
    if (
      !current ||
      current !== run.identity ||
      disposed ||
      run !== owner ||
      run.generation !== generation ||
      options.session() !== run.session
    )
      throw new MeetingIdentityRevokedError();
    return run;
  };
  const invalidate = () => {
    generation++;
    abort?.abort();
    abort = undefined;
    refreshing = undefined;
    owner = undefined;
    snapshot = undefined;
    opening = undefined;
    creating = undefined;
    retryNote = undefined;
    detectionEnabled = false;
    permissionAsked = false;
    identityRefusals = 0;
    // Revoke the native epoch immediately, then stop any enable that completes late.
    let stopping: Promise<void>;
    try {
      stopping = options.detection.revoke();
    } catch {
      stopping = Promise.reject(new Error("Meeting detection cleanup unavailable"));
    }
    const stopped = stopping.catch(() =>
      options.onError(new Error("Meeting detection cleanup unavailable")),
    );
    revoke = queueDetection(async () => {
      await stopped;
      await options.detection.revoke();
    }).catch(() => options.onError(new Error("Meeting detection cleanup unavailable")));
    publish({ phase: "loading", events: [] });
  };
  const syncDetection = (run: NonNullable<typeof owner>) =>
    queueDetection(async () => {
      await valid(run);
      const permission = await options.detection.permission();
      await valid(run);
      if (permission !== "granted") {
        if (detectionEnabled) {
          await options.detection.revoke();
          await valid(run);
          detectionEnabled = false;
        }
        return "permission" as const;
      }
      await valid(run);
      if (!detectionEnabled || options.detection.isEnabled?.() === false) {
        await options.detection.enable();
        await valid(run);
        detectionEnabled = true;
      }
      if (snapshot)
        await options.detection.updateCalendar(
          snapshot.events.filter((event) => !event.allDay).slice(0, 200),
        );
      await valid(run);
      return "active" as const;
    });
  const refresh = (): Promise<void> => {
    if (disposed) return Promise.reject(new Error("Meeting menu disposed"));
    if (refreshing) return refreshing;
    const expected = generation;
    const controller = new AbortController();
    abort = controller;
    const deadline = setTimeout(
      () => controller.abort(new DOMException("Meeting identity timed out", "TimeoutError")),
      15000,
    );
    deadline.unref();
    const work = (async () => {
      let session: S;
      let id: string;
      try {
        session = options.session();
        id = await identity(session, controller.signal);
        identityRefusals = 0;
      } catch (error) {
        if (expected !== generation || disposed) return;
        const confirmed = isConfirmedRevocation(error);
        const refused = error instanceof MeetingIdentityRefusedError;
        if (confirmed) {
          invalidate();
          publish({ phase: "signed-out", events: [] });
          return;
        }
        if (refused) {
          identityRefusals += 1;
          if (!owner || identityRefusals >= IDENTITY_REFUSALS_BEFORE_REVOKE) {
            invalidate();
            publish({ phase: "signed-out", events: [] });
            return;
          }
          // A single 401/403 must not discard an active recording or wipe scheduled meetings.
          publish({
            phase: "unavailable",
            events: snapshot?.events ?? [],
            ...(state.detection ? { detection: state.detection } : {}),
          });
          return;
        }
        // Transient unavailability (timeout, 5xx, network blip) must never revoke an established
        // session, kill an active recording, or clear cached scheduled notifications.
        if (!owner) invalidate();
        publish({
          phase: "unavailable",
          events: snapshot?.events ?? [],
          ...(state.detection ? { detection: state.detection } : {}),
        });
        return;
      }
      if (
        disposed ||
        expected !== generation ||
        controller.signal.aborted ||
        options.session() !== session
      )
        return;
      if (owner && (owner.session !== session || owner.identity !== id)) {
        invalidate();
        // A new owner gets a new read; the previous owner's result is never relabelled.
        return refresh();
      }
      owner ??= { session, identity: id, generation };
      const run = owner;
      try {
        // Call detection does not need the calendar: a paused or failing provider still leaves calls to detect.
        const result = await (options.readCalendar ?? readMeetingCalendarSnapshot)({
          session: options.session,
          identity: (session) => identity(session, controller.signal),
          origin: options.origin,
          now: options.now ?? Date.now,
          signal: controller.signal,
        }).catch((error: unknown) => {
          if (isConfirmedRevocation(error)) throw error;
          if (error instanceof MeetingIdentityRefusedError) throw error;
          return undefined;
        });
        await valid(run);
        if (result && controller.signal.aborted) return;
        // Keep the last known snapshot when the calendar backend is momentarily unreachable so
        // scheduled notifications stay armed instead of disappearing on a single blip.
        if (result) snapshot = result;
        let detection: MeetingMenuState["detection"];
        try {
          detection = await syncDetection(run);
        } catch {
          await valid(run);
          detection = "unavailable";
        }
        await valid(run);
        publish(
          result
            ? {
                phase: result.providerState.needsConnection ? "disconnected" : "ready",
                events: result.events,
                partial: result.providerState.partial,
                detection,
              }
            : { phase: "unavailable", events: snapshot?.events ?? [], detection },
        );
      } catch (error) {
        if (disposed || expected !== generation) return;
        if (isConfirmedRevocation(error)) {
          invalidate();
          publish({ phase: "signed-out", events: [] });
        } else if (error instanceof MeetingIdentityRefusedError) {
          identityRefusals += 1;
          if (identityRefusals >= IDENTITY_REFUSALS_BEFORE_REVOKE) {
            invalidate();
            publish({ phase: "signed-out", events: [] });
          } else {
            publish({
              phase: "unavailable",
              events: snapshot?.events ?? [],
              ...(state.detection ? { detection: state.detection } : {}),
            });
          }
        } else {
          publish({
            phase: "unavailable",
            events: snapshot?.events ?? [],
            ...(state.detection ? { detection: state.detection } : {}),
          });
        }
      }
    })().finally(() => {
      clearTimeout(deadline);
      if (abort === controller) abort = undefined;
      if (refreshing === work) refreshing = undefined;
    });
    refreshing = work;
    return work;
  };
  const eventCurrent = (run: typeof owner, event: Snapshot["events"][number]) => {
    const signature = calendarSignature(event);
    return () =>
      !!run &&
      !disposed &&
      owner === run &&
      options.session() === run.session &&
      snapshot?.events.some(
        (candidate) =>
          candidate.calendarId === event.calendarId &&
          candidate.allDay === event.allDay &&
          calendarSignature(candidate) === signature,
      ) === true;
  };
  const requireCurrentEvent = (isCurrent: () => boolean) => {
    if (!isCurrent()) throw new Error("Meeting changed; refresh the menu");
  };
  const calendarNote = (
    run: typeof owner,
    current: Snapshot,
    event: MenuBarEvent,
    isCurrent = eventCurrent(run, event),
  ) =>
    openCalendarMeetingNote({
      session: options.session,
      identity: async (session) => {
        const authorized = await valid(run);
        if (session !== authorized.session) throw new MeetingIdentityRevokedError();
        requireCurrentEvent(isCurrent);
        return authorized.identity;
      },
      origin: options.origin,
      eventId: event.id,
      ...(!event.allDay ? { expectedStart: event.scheduledStart } : {}),
      endAfter: current.endAfter,
      startBefore: current.startBefore,
    });
  const noteForEvent = async (eventId: string, expectedStart: string) => {
    const run = owner,
      current = snapshot;
    await valid(run);
    const event = current?.events.find((candidate) => candidate.id === eventId);
    if (
      !current ||
      current !== snapshot ||
      !event ||
      event.allDay ||
      Date.parse(event.scheduledStart) !== Date.parse(expectedStart)
    )
      throw new Error("Meeting changed; refresh the menu");
    return calendarNote(run, current, event);
  };
  const openMeeting = (event: MenuBarEvent, join: boolean) => {
    if (opening) return opening;
    const run = owner,
      current = snapshot;
    const work = (async () => {
      await valid(run);
      if (!current || current !== snapshot || !current.events.includes(event))
        throw new Error("Meeting changed; refresh the menu");
      const isCurrent = eventCurrent(run, event);
      if (join && event.joinUrl) {
        const url = new URL(event.joinUrl);
        if (url.protocol !== "https:" || url.username || url.password)
          throw new Error("Meeting link unavailable");
        await valid(run);
        requireCurrentEvent(isCurrent);
        if (!options.joinMeeting) throw new Error("Meeting join unavailable");
        await options.joinMeeting(url.href);
      }
      const id = await calendarNote(run, current, event, isCurrent);
      await valid(run);
      requireCurrentEvent(isCurrent);
      options.openNote(id);
      if (join) {
        if (!options.startRecordingNote) throw new Error("Meeting recording unavailable");
        await valid(run);
        requireCurrentEvent(isCurrent);
        await options.startRecordingNote(id, event, isCurrent);
        await valid(run);
      }
    })().finally(() => {
      if (opening === work) opening = undefined;
    });
    opening = work;
    return work;
  };
  return {
    refresh,
    invalidate,
    openMeeting,
    noteForEvent,
    start() {
      if (disposed) throw new Error("Meeting menu disposed");
      if (timer) return;
      void refresh().catch(() => options.onError(new Error("Meeting calendar unavailable")));
      timer = setInterval(() => {
        void refresh().catch(() => options.onError(new Error("Meeting calendar unavailable")));
      }, 60000);
      timer.unref();
    },
    async fixPermissions() {
      await valid();
      if (options.requestPermissions && !permissionAsked) {
        permissionAsked = true;
        try {
          await options.requestPermissions();
        } catch {
          throw new Error("Meeting access unavailable");
        } finally {
          permissionAsked = false;
        }
      }
      const pending = refreshing;
      if (pending) await pending;
      await valid();
      await refresh();
    },
    newNote(title = options.newNoteTitle ?? "", isCurrent = alwaysCurrent): Promise<void> {
      if (!isCurrent()) return Promise.reject(new MeetingIdentityRevokedError());
      if (options.blockNewNote?.()) return Promise.resolve();
      if (creating)
        return creating.title === title && creating.isCurrent === isCurrent
          ? creating.work
          : Promise.reject(new Error("Another note creation is in progress"));
      const check = async (expected = owner) => {
        if (!isCurrent()) throw new MeetingIdentityRevokedError();
        const run = await valid(expected);
        if (!isCurrent()) throw new MeetingIdentityRevokedError();
        return run;
      };
      const work = (async () => {
        const run = await check();
        if (options.blockNewNote?.()) return;
        let id = retryNote?.run === run && retryNote.title === title ? retryNote.id : undefined;
        if (!id) {
          const response = await run.session.fetch(
            new URL("/_agent-native/actions/create-meeting-note", options.origin).href,
            {
              method: "POST",
              credentials: "include",
              redirect: "error",
              headers: { "Content-Type": "application/json", "X-Agent-Native-CSRF": "1" },
              body: JSON.stringify({ title }),
            },
          );
          await check(run);
          if (!response.ok) throw new Error("New note unavailable");
          const raw: unknown = await response.json();
          await check(run);
          const created = (raw as { note?: { id?: unknown } } | null)?.note?.id;
          if (typeof created !== "string" || !created || created.length > 128)
            throw new Error("New note unavailable");
          id = created;
          retryNote = { run, id, title };
        }
        options.openNote(id);
        if (!options.startRecordingNote) throw new Error("Meeting recording unavailable");
        await check(run);
        await options.startRecordingNote(id, undefined, isCurrent);
        await check(run);
        retryNote = undefined;
      })().finally(() => {
        if (creating?.work === work) creating = undefined;
      });
      creating = { title, isCurrent, work };
      return work;
    },
    async dispose() {
      if (disposed) return;
      if (timer) clearInterval(timer);
      timer = undefined;
      disposed = true;
      invalidate();
      await revoke;
    },
  };
}
