import { readMeetingCalendarSnapshot, openCalendarMeetingNote } from "./calendar-source.ts";
import { readMeetingIdentity, MeetingIdentityRevokedError } from "./identity.ts";
import type { MenuBarEvent, MeetingMenuState } from "./menubar.ts";
import type { VoiceSession } from "../dictation/flow.ts";

type Snapshot = Awaited<ReturnType<typeof readMeetingCalendarSnapshot>>;
export function createMeetingMenuSession<S extends VoiceSession>(options: {
  origin: string;
  session(): S;
  now?(): number;
  identity?(session: S): Promise<string>;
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
  let opening: Promise<void> | undefined;
  const identity =
    options.identity ?? ((session: S) => readMeetingIdentity(session, options.origin));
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
    detectionEnabled = false;
    permissionAsked = false;
    // Chain teardown before the next enable so a stale owner cannot stop its replacement.
    revoke = revoke
      .then(() => options.detection.revoke())
      .catch(() => options.onError(new Error("Meeting detection cleanup unavailable")));
    publish({ phase: "loading", events: [] });
  };
  const syncDetection = async (run: NonNullable<typeof owner>) => {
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
    await revoke;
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
  };
  const refresh = (): Promise<void> => {
    if (disposed) return Promise.reject(new Error("Meeting menu disposed"));
    if (refreshing) return refreshing;
    const expected = generation;
    const controller = new AbortController();
    abort = controller;
    const deadline = setTimeout(() => controller.abort(), 15000);
    deadline.unref();
    const work = (async () => {
      let session: S;
      let id: string;
      try {
        session = options.session();
        id = await identity(session);
      } catch (error) {
        if (expected !== generation || disposed) return;
        invalidate();
        publish({
          phase: error instanceof MeetingIdentityRevokedError ? "signed-out" : "unavailable",
          events: [],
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
        const result = await (options.readCalendar ?? readMeetingCalendarSnapshot)({
          session: options.session,
          identity,
          origin: options.origin,
          now: options.now ?? Date.now,
          signal: controller.signal,
        });
        await valid(run);
        if (controller.signal.aborted) return;
        snapshot = result;
        let detection: MeetingMenuState["detection"];
        try {
          detection = await syncDetection(run);
        } catch {
          await valid(run);
          detection = "unavailable";
        }
        await valid(run);
        publish({
          phase: result.providerState.needsConnection ? "disconnected" : "ready",
          events: result.events,
          partial: result.providerState.partial,
          detection,
        });
      } catch (error) {
        if (disposed || expected !== generation) return;
        snapshot = undefined;
        if (error instanceof MeetingIdentityRevokedError) {
          invalidate();
          publish({ phase: "signed-out", events: [] });
        } else
          publish({
            phase: "unavailable",
            events: [],
            ...(state.detection ? { detection: state.detection } : {}),
          });
      }
    })().finally(() => {
      clearTimeout(deadline);
      if (abort === controller) abort = undefined;
      if (refreshing === work) refreshing = undefined;
    });
    refreshing = work;
    return work;
  };
  const openMeeting = (event: MenuBarEvent, join: boolean) => {
    if (opening) return opening;
    const run = owner,
      current = snapshot;
    const work = (async () => {
      await valid(run);
      if (!current || current !== snapshot || !current.events.includes(event))
        throw new Error("Meeting changed; refresh the menu");
      if (join && event.joinUrl) {
        const url = new URL(event.joinUrl);
        if (url.protocol !== "https:" || url.username || url.password)
          throw new Error("Meeting link unavailable");
        await valid(run);
        if (!options.joinMeeting) throw new Error("Meeting join unavailable");
        await options.joinMeeting(url.href);
        await valid(run);
        if (current !== snapshot) throw new Error("Meeting changed; refresh the menu");
      }
      const id = await openCalendarMeetingNote({
        session: options.session,
        identity,
        origin: options.origin,
        eventId: event.id,
        endAfter: current.endAfter,
        startBefore: current.startBefore,
      });
      await valid(run);
      options.openNote(id);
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
      await valid();
      await refresh();
    },
    async newNote() {
      const run = await valid();
      const response = await run.session.fetch(
        new URL("/_agent-native/actions/create-meeting-note", options.origin).href,
        {
          method: "POST",
          credentials: "include",
          redirect: "error",
          headers: { "Content-Type": "application/json", "X-Agent-Native-CSRF": "1" },
          body: JSON.stringify({ title: options.newNoteTitle ?? "" }),
        },
      );
      await valid(run);
      if (!response.ok) throw new Error("New note unavailable");
      const raw: unknown = await response.json();
      await valid(run);
      const id = (raw as { note?: { id?: unknown } } | null)?.note?.id;
      if (typeof id !== "string" || !id || id.length > 128) throw new Error("New note unavailable");
      options.openNote(id);
    },
    async dispose() {
      if (disposed) return;
      if (timer) clearInterval(timer);
      timer = undefined;
      invalidate();
      disposed = true;
      await revoke;
    },
  };
}
