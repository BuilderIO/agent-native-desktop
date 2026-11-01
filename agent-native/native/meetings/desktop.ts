import { readMeetingCalendar } from "./calendar-source.ts";
import { sessionIdentity, type VoiceSession } from "../dictation/flow.ts";
import { createMeetingFlow, type MeetingState } from "./flow.ts";
import {
  createMeetingDetection,
  createDetectionHelper,
  type DetectionNotice,
  detectionKeyFor,
} from "./detection.ts";
import { type MeetingSurfaces, type MeetingSurfacesOptions, type MeetingItem } from "./surfaces.ts";

type FlowOptions = Parameters<typeof createMeetingFlow>[0];
type Flow = ReturnType<typeof createMeetingFlow>;
type DetectionOptions = Parameters<typeof createMeetingDetection<VoiceSession>>[0];
export type DesktopMeetingOptions = Omit<FlowOptions, "onState" | "onNoteCreated"> & {
  permissionGranted(): Promise<boolean>;
  createDetectionHelper?: DetectionOptions["createHelper"];
  /** The Electron adapter supplies windows and a dedicated tray. */
  createSurfaces(
    options: Pick<MeetingSurfacesOptions, "actions" | "isOwnerCurrent">,
  ): MeetingSurfaces;
  createFlow?: (options: FlowOptions) => Flow;
  openNote(id: string): void;
  openNotes(): void;
  openSettings(): void;
  openQuickChat(): void;
  submitQuickChat?(prompt: string): void | Promise<void>;
  onError(error: Error): void;
  onState?(state: MeetingState): void;
  /** Defaults on; tests may supply their own calendar snapshots. */
  calendarPolling?: boolean;
  /** QA profiles use a tagged title; ordinary profiles default to an untitled note. */
  newNoteTitle?: string;
};
type Owner = { session: VoiceSession; identity: string; epoch: number };
const sourceKey = detectionKeyFor;

/** Owns the path from a permission-approved detection to a user-approved recording.
 * The shell must call revoke on logout/workspace switch, and dispose on quit.
 * No permissions are requested and no recording starts just because a call is detected.
 */
export function createMeetingDesktop(options: DesktopMeetingOptions) {
  const origin = new URL(options.origin).origin;
  let epoch = 0,
    disposed = false;
  let owner: Owner | undefined;
  let flowOwner: Owner | undefined;
  let revoking: Promise<void> | undefined;
  let surfaces: MeetingSurfaces | undefined;
  let pendingNotice: DetectionNotice | undefined;
  let recordingSource: string | null | undefined = null;
  let recording = false;
  let captureStarting = false;
  let recordingEpoch = 0;
  let pendingEnd: { notice: DetectionNotice; run: Owner; version: number } | undefined;
  let plannedEnd: ReturnType<typeof setTimeout> | undefined;
  const clearPlannedEnd = () => {
    if (plannedEnd) clearTimeout(plannedEnd);
    plannedEnd = undefined;
  };
  let upcoming: MeetingItem[] = [];
  let enabling: Promise<void> | undefined;
  let operation: Promise<void> | undefined;
  let calendarTimer: ReturnType<typeof setInterval> | undefined;
  let calendarAbort: AbortController | undefined;
  let refreshing: Promise<void> | undefined;
  const report = (error: unknown) =>
    options.onError(error instanceof Error ? error : new Error("Meeting operation failed"));
  const current = (run: Owner | undefined = owner): run is Owner => {
    try {
      return (
        !!run &&
        !disposed &&
        owner === run &&
        run.epoch === epoch &&
        options.session() === run.session
      );
    } catch {
      return false;
    }
  };
  const assertCurrent = (run: Owner | undefined) => {
    if (!run || !current(run)) throw new Error("Meeting session changed");
  };
  const draw = () => surfaces?.update({ upcoming, recording }).catch(report);
  const revoke = async () => {
    epoch++;
    recordingEpoch++;
    clearPlannedEnd();
    if (calendarTimer) clearInterval(calendarTimer);
    calendarTimer = undefined;
    calendarAbort?.abort();
    calendarAbort = undefined;
    refreshing = undefined;
    owner = undefined;
    flowOwner = undefined;
    pendingNotice = undefined;
    pendingEnd = undefined;
    recordingSource = null;
    recording = false;
    upcoming = [];
    surfaces?.revoke();
    surfaces = undefined;
    // Invalidate synchronously before either asynchronous helper cleanup starts.
    const cleanup = Promise.all([detection.disable(), flow.cancel()]).then(() => {});
    revoking = cleanup;
    try {
      await cleanup;
    } finally {
      if (revoking === cleanup) revoking = undefined;
    }
  };
  const authorize = async (run = owner) => {
    try {
      if (!current(run)) throw new Error("Meeting session changed");
      const identity = await sessionIdentity(run.session, origin);
      if (!current(run) || identity !== run.identity) throw new Error("Meeting session changed");
      return run;
    } catch (error) {
      if (owner === run) await revoke();
      throw error;
    }
  };
  const flow = (options.createFlow ?? createMeetingFlow)({
    ...options,
    onNoteCreated: (id) => {
      if (flowOwner && current(flowOwner)) options.openNote(id);
    },
    onState(state) {
      if (!flowOwner || !current(flowOwner)) return;
      recording = state === "recording" || state === "stopping";
      if (state === "ready" || state === "disabled") {
        recordingSource = null;
        pendingEnd = undefined;
        recordingEpoch++;
        clearPlannedEnd();
      }
      options.onState?.(state);
      if (state === "recording") promptEnded();
      void draw();
    },
  });
  const detection = createMeetingDetection({
    session: options.session,
    identity: (session) => sessionIdentity(session, origin),
    permissionGranted: options.permissionGranted,
    onError: report,
    createHelper:
      options.createDetectionHelper ??
      (() => createDetectionHelper(options.executable, options.stateDir)),
    onNotice(notice) {
      if (!current() || recording || captureStarting) return;
      pendingNotice = notice;
      const meeting = notice.event.meeting as { title?: unknown } | undefined;
      const title =
        typeof meeting?.title === "string"
          ? meeting.title
          : "A call is active. Record meeting notes?";
      void surfaces?.showAskToRecord(title).catch(report);
    },
    onEnd(notice) {
      if (!current()) return;
      if (pendingNotice && sourceKey(pendingNotice.event) === sourceKey(notice.event)) {
        pendingNotice = undefined;
        surfaces?.hideNotice();
      }
      if (owner && recordingSource != null && recordingSource === sourceKey(notice.event)) {
        pendingEnd = { notice, run: owner, version: recordingEpoch };
        if (recording) promptEnded();
      }
    },
    onClear() {
      pendingNotice = undefined;
      surfaces?.hideNotice();
      if (owner && !detection.owner()) void revoke().catch(report);
    },
  });
  function promptEnded() {
    const ended = pendingEnd;
    if (!ended) return;
    pendingEnd = undefined;
    void ended.notice
      .authorize()
      .then(() => {
        if (current(ended.run) && recording && ended.version === recordingEpoch)
          return surfaces?.showEndPrompt("The call ended. Finish recording?");
      })
      .catch(report);
  }
  const single = (action: () => Promise<void>) => {
    if (operation) return operation;
    const work = action();
    operation = work;
    void work
      .finally(() => {
        if (operation === work) operation = undefined;
      })
      .catch(() => {});
    return work;
  };
  const startRecording = (expected = owner) =>
    single(async () => {
      const run = await authorize(expected);
      const notice = pendingNotice;
      if (!(await options.permissionGranted()))
        throw new Error("Meeting capture permission required");
      await authorize(run);
      await notice?.authorize();
      await authorize(run);
      assertCurrent(run);
      if (notice && notice !== pendingNotice) throw new Error("Meeting notice expired");
      recordingEpoch++;
      recordingSource = notice ? sourceKey(notice.event) : null;
      pendingNotice = undefined;
      surfaces?.hideNotice();
      try {
        captureStarting = true;
        flowOwner = run;
        const meeting =
          notice?.event.source === "calendar"
            ? (notice.event.meeting as Record<string, unknown>)
            : undefined;
        const title =
          options.newNoteTitle?.slice(0, 500) ??
          (typeof meeting?.title === "string" ? meeting.title.slice(0, 500) : "");
        await flow.startNew(title);
        if (notice?.event.source === "calendar") {
          const meeting = notice.event.meeting as Record<string, unknown> | undefined;
          const rawEnd = meeting?.scheduled_end ?? meeting?.scheduledEnd;
          const end = typeof rawEnd === "string" ? Date.parse(rawEnd) : NaN;
          const version = recordingEpoch;
          if (Number.isFinite(end) && end - Date.now() <= 2_147_483_647) {
            plannedEnd = setTimeout(
              () => {
                void authorize(run)
                  .then(() => {
                    if (recording && version === recordingEpoch)
                      return surfaces?.showEndPrompt(
                        "The scheduled meeting ended. Finish recording?",
                      );
                  })
                  .catch(report);
              },
              Math.max(0, end - Date.now()),
            );
            plannedEnd.unref();
          }
        }
      } catch (error) {
        recordingSource = null;
        throw error;
      } finally {
        captureStarting = false;
      }
    });
  const finish = (expected = owner) =>
    single(async () => {
      const run = await authorize(expected);
      assertCurrent(run);
      await flow.stop();
      surfaces?.hideNotice();
    });
  const newNote = (expected = owner, title = options.newNoteTitle?.slice(0, 500) ?? "") =>
    single(async () => {
      const run = await authorize(expected);
      assertCurrent(run);
      const response = await run.session.fetch(
        new URL("/_agent-native/actions/create-meeting-note", origin).href,
        {
          method: "POST",
          credentials: "include",
          redirect: "error",
          headers: { "Content-Type": "application/json", "X-Agent-Native-CSRF": "1" },
          body: JSON.stringify({ title }),
        },
      );
      await authorize(run);
      if (!response.ok) throw new Error("Could not create meeting note");
      const data: unknown = await response.json();
      await authorize(run);
      const id = (data as { note?: { id?: unknown } } | null)?.note?.id;
      if (typeof id !== "string" || !id || id.length > 128)
        throw new Error("Invalid meeting note response");
      assertCurrent(run);
      options.openNote(id);
    });
  const safe = (action: () => Promise<unknown>) => () => {
    void action().catch(report);
  };
  const enable = async () => {
    if (disposed) throw new Error("Meeting desktop disposed");
    if (revoking) await revoking;
    if (disposed) throw new Error("Meeting desktop disposed");
    if (owner) {
      await authorize();
      return;
    }
    if (enabling) return enabling;
    const token = epoch;
    const work = (async () => {
      const session = options.session();
      const identity = await sessionIdentity(session, origin);
      if (disposed || token !== epoch || options.session() !== session)
        throw new Error("Meeting session changed");
      if (!(await options.permissionGranted()))
        throw new Error("Meeting detection permission required");
      if (disposed || token !== epoch || options.session() !== session)
        throw new Error("Meeting session changed");
      const run = { session, identity, epoch: token };
      owner = run;
      try {
        await authorize(run);
        assertCurrent(run);
        surfaces = options.createSurfaces({
          isOwnerCurrent: () => current(run),
          actions: {
            newNote: safe(() => newNote(run)),
            startRecording: safe(() => startRecording(run)),
            stopRecording: safe(() => finish(run)),
            openNotes: safe(async () => {
              await authorize(run);
              assertCurrent(run);
              options.openNotes();
            }),
            openSettings: safe(async () => {
              await authorize(run);
              assertCurrent(run);
              options.openSettings();
            }),
            openMeeting: (id) => {
              // A calendar event id is never a document id. Create a private note
              // using the accessible event title instead of opening a wrong record.
              const event = upcoming.find((item) => item.id === id);
              if (event) void newNote(run, event.title.slice(0, 500)).catch(report);
            },
            openQuickChat: safe(async () => {
              await authorize(run);
              assertCurrent(run);
              options.openQuickChat();
            }),
            submitQuickChat: options.submitQuickChat
              ? async (prompt) => {
                  await authorize(run);
                  assertCurrent(run);
                  if (!prompt.trim() || prompt.length > 4000)
                    throw new Error("Invalid quick chat prompt");
                  await options.submitQuickChat!(prompt);
                  assertCurrent(run);
                }
              : undefined,
          },
        });
        await detection.enable();
        await authorize(run);
        assertCurrent(run);
        await draw();
        if (options.calendarPolling !== false) {
          calendarAbort = new AbortController();
          void refreshCalendar().catch(report);
          calendarTimer = setInterval(() => {
            void refreshCalendar().catch(report);
          }, 60_000);
          calendarTimer.unref();
        }
      } catch (error) {
        if (owner === run) await revoke();
        throw error;
      }
    })();
    enabling = work;
    try {
      await work;
    } finally {
      if (enabling === work) enabling = undefined;
    }
  };
  const updateCalendar = async (meetings: Record<string, unknown>[], expected = owner) => {
    const run = await authorize(expected);
    await detection.updateCalendar(meetings);
    await authorize(run);
    assertCurrent(run);
    upcoming = meetings.flatMap((event) =>
      typeof event.id === "string" && typeof event.title === "string"
        ? [
            {
              id: event.id,
              title: event.title,
              ...(typeof event.scheduledStart === "string"
                ? { startAt: event.scheduledStart }
                : {}),
            },
          ]
        : [],
    );
    await draw();
  };
  const refreshCalendar = () => {
    if (refreshing) return refreshing;
    const expected = owner;
    const work = (async () => {
      const run = await authorize(expected);
      const meetings = await readMeetingCalendar({
        session: options.session,
        identity: (session) => sessionIdentity(session, origin),
        origin,
        now: Date.now,
        signal: calendarAbort?.signal,
      });
      await authorize(run);
      await updateCalendar(meetings, run);
    })().catch(async (error) => {
      if (expected && current(expected)) {
        await detection.updateCalendar([]).catch(report);
        if (current(expected)) {
          upcoming = [];
          await draw();
        }
      }
      throw error;
    });
    refreshing = work;
    void work
      .finally(() => {
        if (refreshing === work) refreshing = undefined;
      })
      .catch(() => {});
    return work;
  };
  return {
    enable,
    startRecording: () => startRecording(),
    finish: () => finish(),
    newNote: () => newNote(),
    revoke,
    updateCalendar,
    refreshCalendar,
    async showQuickChat() {
      await authorize();
      await surfaces?.showQuickChat();
    },
    enableHotCorner(enabled: boolean) {
      if (current()) surfaces?.enableHotCorner(enabled);
    },
    async sampleCorner(point: { x: number; y: number }, now: number) {
      if (!current()) return;
      await surfaces?.sampleCorner(point, now);
    },
    async dispose() {
      if (disposed) return;
      disposed = true;
      await revoke();
      await Promise.all([detection.dispose(), flow.dispose()]);
    },
  };
}
