import * as NodeCrypto from "node:crypto";
import {
  createNotificationPreferencesAdapter,
  type NotificationPreferencesBackend,
} from "./notification-preferences.ts";
import {
  isDetectedNotificationSilenced,
  isKnownNotificationApplicationId,
  notificationApplicationId,
  notificationApplicationLabel,
} from "./notification-applications.ts";
import {
  createMeetingPreferencesStore,
  defaultMeetingPreferences,
  parseMeetingPreferences,
  migrateMeetingPreferences,
  type MeetingPreferencesV2,
  type MeetingPreferences,
} from "./preferences.ts";
import {
  readLiveMeetingNote,
  RecordingTimingAccessDeniedError,
  RecordingTimingUnavailableError,
  type LiveMeetingNote,
} from "./live-note.ts";
import { readMeetingCalendar } from "./calendar-source.ts";
import type { VoiceSession } from "../dictation/flow.ts";
import {
  readMeetingIdentity,
  MeetingIdentityRefusedError,
  MeetingIdentityRevokedError,
} from "./identity.ts";
import { createMeetingFlow, type MeetingState } from "./flow.ts";
import { createLocalSpeechPool } from "./meeting-local-stream.ts";
import { ChunkUploadError } from "./meeting-chunk-recording.ts";
import { MeetingWidgetTranscript } from "./meeting-widget-transcript.ts";
import type { MeetingAudioLevels } from "./audio-levels.ts";
import {
  createMeetingDetection,
  createDetectionHelper,
  type DetectionNotice,
  detectionKeyFor,
} from "./detection.ts";
import { type MeetingSurfaces, type MeetingSurfacesOptions, type MeetingItem } from "./surfaces.ts";

type FlowOptions = Parameters<typeof createMeetingFlow>[0];
type Flow = Omit<ReturnType<typeof createMeetingFlow>, "startForNote" | "recover"> &
  Partial<Pick<ReturnType<typeof createMeetingFlow>, "startForNote" | "recover">>;
type DetectionOptions = Parameters<typeof createMeetingDetection<VoiceSession>>[0];
export type DesktopMeetingOptions = Omit<
  FlowOptions,
  "onState" | "onNoteCreated" | "onAudioLevels" | "onAudioLevelsCleared" | "onSilence"
> & {
  permissionGranted(sources?: { systemAudio: boolean }): Promise<boolean>;
  detectionPermissionGranted?(): Promise<boolean>;
  createDetectionHelper?: DetectionOptions["createHelper"];
  /** The Electron adapter supplies windows and a dedicated tray. */
  createSurfaces(
    options: Pick<MeetingSurfacesOptions, "actions" | "isOwnerCurrent"> & {
      callDetectedFor(joinUrl: string): boolean;
    },
  ): MeetingSurfaces;
  createFlow?: (options: FlowOptions) => Flow;
  /** One line per lifecycle decision, so a vanished widget always says why. */
  log?(line: string): void;
  openNote(id: string, options?: { reveal?: boolean }): void;
  openNotes(): void;
  openSettings(): void;
  /** Optional: the shell owns no product widget, so it no longer wires a Chat action here. */
  openQuickChat?(): void;
  submitQuickChat?(prompt: string): void | Promise<void>;
  onError(error: Error): void;
  onState?(state: MeetingState): void;
  onRevoked?(): void;
  /** Null clears the previous recording's levels; mute remains unknown when unobserved. */
  onAudioLevels?(levels: MeetingAudioLevels | null): void;
  /** Defaults on; tests may supply their own calendar snapshots. */
  calendarPolling?: boolean;
  /** Delay before a detected-call offer; the ordinary default is two seconds. */
  callNoticeDelayMs?: number;
  /** Minimum interval between presented detected-call offers. */
  callNoticeCooldownMs?: number;
  /** Supplied by the account rollout owner; absent uses the notice fallback. */
  compactCallOffers?: boolean;
  /** The app locale for notice times; absent uses the process locale. */
  locale?(): string | undefined;
  /**
   * The inactivity pair the account configures, in ms: `warningMs` shows "Are you still there?"
   * and `autoStopMs` stops on its own. Absent (the default) leaves the feature off, which is what
   * the original does when the two timeouts are unconfigured (90616dbf…:301066-301160, s3()).
   */
  inactivityTimeouts?(): { warningMs?: number; autoStopMs?: number } | undefined;
  /** QA profiles use a tagged title; ordinary profiles default to an untitled note. */
  newNoteTitle?: string;
  /** The note linked to a calendar event, so a recording started from its offer keeps attendees. */
  calendarNoteFor?(eventId: string): Promise<string>;
  preferencesStore?(
    identity: string,
  ): Pick<ReturnType<typeof createMeetingPreferencesStore>, "load" | "save"> &
    Partial<Pick<ReturnType<typeof createMeetingPreferencesStore>, "loadV2" | "saveV2">>;
  /** Host policy only; absent means device-owner authentication is not enabled. */
  notificationAuthentication?: NotificationPreferencesBackend["authentication"];
};
type Owner = { session: VoiceSession; identity: string; epoch: number };
const sourceKey = detectionKeyFor;
export const CALL_END_GRACE_MS = 2000;

// The e2e rig parses these lines to time each step; keep the prefix and JSON shape.
export const MEETING_TIMELINE_PREFIX = "meetings.timeline ";
export const meetingTimelineLine = (event: string, detail: Record<string, unknown> = {}) =>
  `${MEETING_TIMELINE_PREFIX}${JSON.stringify({ event, at: Date.now(), ...detail })}`;

/** The app's own locale, so notice times read the way the rest of the app reads them. */
function noticeTimeRange(
  start: unknown,
  end: unknown,
  locale?: () => string | undefined,
): string | undefined {
  const from = typeof start === "string" ? Date.parse(start) : NaN;
  const to = typeof end === "string" ? Date.parse(end) : NaN;
  if (!Number.isFinite(from) || !Number.isFinite(to)) return undefined;
  const tag = locale?.();
  const clock = (at: number) =>
    new Date(at).toLocaleTimeString(tag || undefined, { hour: "numeric", minute: "2-digit" });
  return `${clock(from)} - ${clock(to)}`;
}

const callAppNames: Record<string, string> = {
  zoom: "Zoom",
  teams: "Microsoft Teams",
  meet: "Google Meet",
  webex: "Webex",
  slack: "Slack",
  facetime: "FaceTime",
  whatsapp: "WhatsApp",
};

/** The meeting link itself, if it is one we are willing to open: https, no credentials. */
function joinLink(value: unknown): string | undefined {
  if (typeof value !== "string" || !value) return;
  try {
    const url = new URL(value);
    if (url.protocol !== "https:" || url.username || url.password) return;
    return url.href;
  } catch {
    return;
  }
}
const isConfirmedRevocation = (error: unknown): boolean =>
  error instanceof MeetingIdentityRevokedError && !(error instanceof MeetingIdentityRefusedError);

function joinPlatform(value: unknown): string | undefined {
  if (typeof value !== "string" || !value) return;
  try {
    const url = new URL(value);
    if (url.protocol !== "https:" || url.username || url.password) return;
    if (url.hostname === "meet.google.com") return "meet";
    if (url.hostname === "teams.microsoft.com") return "teams";
    if (url.hostname === "zoom.us" || url.hostname.endsWith(".zoom.us")) return "zoom";
    if (url.hostname.endsWith(".webex.com")) return "webex";
  } catch {
    return;
  }
}
function platformFromKey(key: string): string | undefined {
  try {
    const parsed: unknown = JSON.parse(key);
    return Array.isArray(parsed) && typeof parsed[1] === "string" ? parsed[1] : undefined;
  } catch {
    return;
  }
}
function joinAppName(value: unknown): string | undefined {
  if (typeof value !== "string" || !value) return;
  try {
    const url = new URL(value);
    if (url.protocol !== "https:" || url.username || url.password) return;
    if (url.hostname === "meet.google.com") return "Meet";
    if (url.hostname === "teams.microsoft.com") return "Microsoft Teams";
    if (url.hostname === "zoom.us" || url.hostname.endsWith(".zoom.us")) return "Zoom";
    if (url.hostname.endsWith(".webex.com")) return "Webex";
  } catch {
    return;
  }
}

/**
 * Guarded settings seam for the desktop host. `read` returns the persisted
 * preferences; `update` refuses a write that outlived its owner (checked
 * before and after the await); `openCalendars` only routes while current.
 */
export function meetingSettingsAdapter(options: {
  read(): Promise<MeetingPreferences>;
  update(input: unknown): Promise<MeetingPreferences>;
  openCalendars(): void | Promise<void>;
}): {
  read(): Promise<MeetingPreferences>;
  update(input: MeetingPreferences, isCurrent: () => boolean): Promise<MeetingPreferences>;
  openCalendars(isCurrent: () => boolean): void | Promise<void>;
} {
  return {
    read: () => options.read(),
    async update(input, isCurrent) {
      if (!isCurrent()) throw new Error("Meeting session changed");
      const result = await options.update(input);
      if (!isCurrent()) throw new Error("Meeting session changed");
      return result;
    },
    openCalendars(isCurrent) {
      if (isCurrent()) return options.openCalendars();
    },
  };
}

/** Owns the path from a permission-approved detection to a user-approved recording.
 * The shell must call revoke on logout/workspace switch, and dispose on quit.
 * No permissions are requested and no recording starts just because a call is detected.
 */
export function createMeetingDesktop(options: DesktopMeetingOptions) {
  const origin = new URL(options.origin).origin;
  let preferences = defaultMeetingPreferences();
  let preferenceStore:
    | ReturnType<NonNullable<DesktopMeetingOptions["preferencesStore"]>>
    | undefined;
  let notificationPreferences = migrateMeetingPreferences(preferences);
  let preferenceRevision = NodeCrypto.randomUUID();
  const noticesEnabled = () =>
    notificationPreferences.scheduledNotifications || notificationPreferences.detectedNotifications;
  const noticeBlocked = (event: Record<string, unknown>) => {
    if (event.source === "calendar")
      return notificationPreferences.scheduledNotifications ? undefined : "notices-off";
    if (!notificationPreferences.detectedNotifications) return "notices-off";
    if (isDetectedNotificationSilenced(notificationPreferences.silencedAppIds, event))
      return "app-silenced";
  };
  const noticeAllowed = (event: Record<string, unknown>) => !noticeBlocked(event);
  let settingsQueue: Promise<void> = Promise.resolve();
  let preferenceOwner: Owner | undefined;
  let initializingPreferences: Promise<Owner> | undefined;
  let pausingDetection = false;
  let calendarSnapshot: Record<string, unknown>[] = [];
  let epoch = 0,
    disposed = false;
  let disposing: Promise<void> | undefined;
  let owner: Owner | undefined;
  let flowOwner: Owner | undefined;
  let revoking: Promise<void> | undefined;
  let surfaces: MeetingSurfaces | undefined;
  let pendingNotice: DetectionNotice | undefined;
  const callMeetings = new WeakMap<DetectionNotice, Record<string, unknown>>();
  let callNoticeTimer: ReturnType<typeof setTimeout> | undefined;
  let lastCallNoticeAt: number | undefined;
  const clearCallNoticeTimer = () => {
    if (callNoticeTimer) clearTimeout(callNoticeTimer);
    callNoticeTimer = undefined;
  };
  let recording = false;
  let pendingFinish = false;
  const activeCalls = new Set<string>();
  let recordingCall: string | undefined;
  let recordingCallPlatform: string | undefined;
  let callEndTimer: ReturnType<typeof setTimeout> | undefined;
  const clearCallEnd = () => {
    if (callEndTimer) clearTimeout(callEndTimer);
    callEndTimer = undefined;
  };
  const mark = (event: string, detail: Record<string, unknown> = {}) =>
    options.log?.(meetingTimelineLine(event, detail));
  let transcriptionWarning: string | undefined;
  let markedBlocked = false;
  let inactivityWarning: { autoStopAt: number | null } | null = null;
  let inactivityStop: { minutes: number } | null = null;
  let inactivityStoppedNote: string | undefined;
  let inactivityWarningTimer: ReturnType<typeof setTimeout> | undefined;
  let inactivityStopTimer: ReturnType<typeof setTimeout> | undefined;
  let lastActivityAt = 0;
  let recordingNote: string | undefined;
  let recordingId: string | undefined;
  let timingDeniedRecordingId: string | undefined;
  let liveNote: LiveMeetingNote | undefined;
  let widgetTranscript: MeetingWidgetTranscript | undefined;
  let markedInterim = false;
  let markedLocal = false;
  let liveOffset = 0;
  let liveTimer: ReturnType<typeof setTimeout> | undefined;
  let liveAbort: AbortController | undefined;
  const clearInactivity = () => {
    if (inactivityWarningTimer) clearTimeout(inactivityWarningTimer);
    if (inactivityStopTimer) clearTimeout(inactivityStopTimer);
    inactivityWarningTimer = undefined;
    inactivityStopTimer = undefined;
  };
  const armInactivity = () => {
    clearInactivity();
    const configured = options.inactivityTimeouts?.();
    if (!recording || !configured) return;
    const { warningMs, autoStopMs } = configured;
    const autoStopAt = autoStopMs ? lastActivityAt + autoStopMs : null;
    if (autoStopMs)
      inactivityStopTimer = setTimeout(
        () => {
          options.log?.("meetings: auto-stopping transcription after inactivity");
          mark("stop.requested", { reason: "quiet", note: recordingNote });
          inactivityStop = { minutes: Math.round(autoStopMs / 60_000) };
          inactivityStoppedNote = recordingNote;
          inactivityWarning = null;
          clearInactivity();
          void finish().catch(report);
          void draw();
        },
        Math.max(0, autoStopAt! - Date.now()),
      );
    if (warningMs)
      inactivityWarningTimer = setTimeout(
        () => {
          inactivityWarning = { autoStopAt };
          options.log?.("meetings: warning that the call has gone quiet");
          mark("quiet.warned", { note: recordingNote });
          void draw();
        },
        Math.max(0, lastActivityAt + warningMs - Date.now()),
      );
  };
  const noteActivity = () => {
    lastActivityAt = Date.now();
    if (inactivityWarning) {
      inactivityWarning = null;
      void draw();
    }
    armInactivity();
  };
  const publishLevels = (levels: MeetingAudioLevels | null) => {
    if (!options.createFlow) {
      // Production flow delivers raw-RMS activity via onAudioActivity so normalized quiet room
      // hum cannot keep resetting inactivityTimeouts forever.
    } else {
      const gain = levels
        ? Math.max(
            levels.microphoneMuted === true ? 0 : levels.microphone,
            levels.systemEnabled && levels.systemMuted !== true ? levels.system : 0,
          )
        : 0;
      if (gain > 0.02) noteActivity();
    }
    try {
      surfaces?.setAudioLevels?.(levels);
    } catch (error) {
      report(error);
    }
    try {
      options.onAudioLevels?.(levels);
    } catch (error) {
      report(error);
    }
  };
  const clearInactivityState = () => {
    clearInactivity();
    inactivityWarning = null;
    inactivityStop = null;
    inactivityStoppedNote = undefined;
  };
  const clearLive = () => {
    transcriptionWarning = undefined;
    markedBlocked = false;
    if (liveTimer) clearTimeout(liveTimer);
    liveTimer = undefined;
    liveAbort?.abort();
    liveAbort = undefined;
    liveWork = undefined;
    liveNote = undefined;
    widgetTranscript = undefined;
    markedInterim = false;
    markedLocal = false;
    recordingNote = undefined;
    recordingId = undefined;
    timingDeniedRecordingId = undefined;
    liveOffset = 0;
    publishLevels(null);
  };
  let captureStarting = false;
  let recordingEpoch = 0;
  let upcoming: MeetingItem[] = [];
  let enabling: Promise<void> | undefined;
  const operations = new Map<string, Promise<void>>();
  let calendarTimer: ReturnType<typeof setInterval> | undefined;
  let calendarAbort: AbortController | undefined;
  let refreshing: Promise<void> | undefined;
  const report = (error: unknown) => {
    const failure = error instanceof Error ? error : new Error("Meeting operation failed");
    // A failed operation has to leave a reason in the log, or the only evidence left is a generic sentence
    // on the page ("Could not record or transcribe audio") and nobody can tell which step failed.
    options.log?.(`meeting failed: ${failure.name}: ${failure.message}`);
    try {
      options.onError(failure);
    } catch {
      process.emitWarning("Meeting error reporting is unavailable");
    }
  };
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
    if (!run || !current(run)) throw new MeetingIdentityRevokedError();
  };
  const draw = () =>
    surfaces
      ?.update({
        upcoming,
        recording,
        pendingFinish,
        ...(liveNote ? { liveNote: widgetTranscript?.note(liveNote) ?? liveNote } : {}),
        ...(transcriptionWarning ? { transcriptionWarning } : {}),
        ...(inactivityWarning ? { inactivityWarning } : {}),
        ...(inactivityStop ? { inactivityStop } : {}),
      })
      .catch(report);
  const revoke = async () => {
    // Quit tears down the session after dispose began; revoking then would discard the recording.
    if (disposed) return;
    options.log?.("meetings: revoking surfaces and recording");
    clearInactivityState();
    clearCallEnd();
    activeCalls.clear();
    recordingCall = undefined;
    recordingCallPlatform = undefined;
    epoch++;
    preferences = defaultMeetingPreferences();
    preferenceStore = undefined;
    preferenceOwner = undefined;
    initializingPreferences = undefined;
    calendarSnapshot = [];
    recordingEpoch++;
    clearLive();
    if (calendarTimer) clearInterval(calendarTimer);
    calendarTimer = undefined;
    calendarAbort?.abort();
    calendarAbort = undefined;
    refreshing = undefined;
    operations.clear();
    captureStarting = false;
    owner = undefined;
    flowOwner = undefined;
    pendingNotice = undefined;
    clearCallNoticeTimer();
    recording = false;
    pendingFinish = false;
    upcoming = [];
    surfaces?.revoke();
    surfaces = undefined;
    try {
      options.onRevoked?.();
    } catch (error) {
      report(error);
    }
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
      if (!current(run)) throw new MeetingIdentityRevokedError();
      const identity = await readMeetingIdentity(run.session, origin);
      if (!current(run) || identity !== run.identity) throw new MeetingIdentityRevokedError();
      return run;
    } catch (error) {
      if (!disposed && owner === run && isConfirmedRevocation(error)) await revoke();
      throw error;
    }
  };
  let liveWork: Promise<void> | undefined;
  function refreshLiveNote(): Promise<void> {
    if (liveWork) return liveWork;
    const work = readLiveNote();
    liveWork = work;
    void work
      .finally(() => {
        if (liveWork === work) liveWork = undefined;
      })
      .catch(report);
    return work;
  }
  async function readLiveNote() {
    if (liveAbort || !recording || !recordingNote || !flowOwner || !current(flowOwner)) return;
    if (liveTimer) clearTimeout(liveTimer);
    liveTimer = undefined;
    const run = flowOwner,
      noteId = recordingNote,
      clientRecordingId = recordingId,
      version = recordingEpoch;
    const abort = new AbortController();
    const transcript = widgetTranscript;
    liveAbort = abort;
    let transcriptCandidate: (LiveMeetingNote & { offset: number }) | undefined;
    const valid = () =>
      current(run) &&
      recording &&
      recordingNote === noteId &&
      recordingId === clientRecordingId &&
      version === recordingEpoch &&
      !abort.signal.aborted;
    try {
      await authorize(run);
      if (!valid()) return;
      const next = await readLiveMeetingNote({
        origin: options.origin,
        noteId,
        session: run.session,
        offset: liveOffset,
        ...(clientRecordingId && timingDeniedRecordingId !== clientRecordingId
          ? { recordingId: clientRecordingId }
          : {}),
        onTranscriptReady: (candidate) => {
          transcriptCandidate = candidate;
        },
        signal: AbortSignal.any([abort.signal, AbortSignal.timeout(15000)]),
      });
      await authorize(run);
      if (!valid()) return;
      const changed = JSON.stringify(liveNote) !== JSON.stringify(next);
      const replaced = transcript?.acceptSaved(next);
      if (!liveNote?.segments.length && next.segments.length)
        mark("transcript.first", { note: noteId });
      liveNote = next;
      liveOffset = next.offset;
      if (changed || replaced) await draw();
      if (next.recordingStopRequested) {
        options.log?.("meetings: stop requested remotely on note; finishing capture");
        mark("stop.requested", { reason: "note", note: noteId });
        void finish(run, version).catch(report);
        return;
      }
    } catch (error) {
      if (valid()) {
        if (
          error instanceof RecordingTimingUnavailableError &&
          transcriptCandidate &&
          clientRecordingId
        ) {
          try {
            await authorize(run);
          } catch {
            return;
          }
          if (!valid() || recordingId !== clientRecordingId || recordingNote !== noteId) return;
          if (error instanceof RecordingTimingAccessDeniedError)
            timingDeniedRecordingId = clientRecordingId;
          const next = {
            ...transcriptCandidate,
            recordingTiming: {
              clientRecordingId,
              captureStartedAtUnixMs: null,
              firstSystemStartMs: null,
              firstSystemTranscriptAtUnixMs: null,
              basis: "unknown" as const,
            },
          };
          const changed = JSON.stringify(liveNote) !== JSON.stringify(next);
          const replaced = transcript?.acceptSaved(next);
          if (!liveNote?.segments.length && next.segments.length)
            mark("transcript.first", { note: noteId });
          liveNote = next;
          liveOffset = next.offset;
          if (changed || replaced) await draw();
          if (next.recordingStopRequested) {
            options.log?.("meetings: stop requested remotely on note; finishing capture");
            mark("stop.requested", { reason: "note", note: noteId });
            void finish(run, version).catch(report);
            return;
          }
        } else {
          liveNote = {
            title: liveNote?.title ?? "Meeting Notes",
            segments: [],
            phase: "unavailable",
          };
          await draw();
        }
      }
    } finally {
      if (liveAbort === abort) liveAbort = undefined;
      if (valid()) {
        liveTimer = setTimeout(() => {
          void refreshLiveNote().catch(report);
        }, 5000);
        liveTimer.unref();
      }
    }
  }
  const localSpeech = options.openLocalSpeech && createLocalSpeechPool(options.openLocalSpeech);
  const flow = (options.createFlow ?? createMeetingFlow)({
    ...(options.log === undefined ? {} : { log: options.log }),
    ...options,
    ...(localSpeech ? { openLocalSpeech: localSpeech.open } : {}),
    captureSources: () => ({ systemAudio: preferences.systemAudio }),
    onTranscript(event) {
      if (!flowOwner || !current(flowOwner) || !recording || !widgetTranscript?.update(event))
        return;
      if (event.kind === "interim" && !markedInterim) {
        markedInterim = true;
        mark("transcript.interim", { note: event.documentId });
      }
      if (event.kind === "local" && !markedLocal) {
        markedLocal = true;
        mark("transcript.local", { note: event.documentId, track: event.track });
      }
      void draw();
      if (event.kind === "final" && !event.segments.length) void refreshLiveNote().catch(report);
    },
    onAudioLevelsCleared(session) {
      if (
        flowOwner &&
        current(flowOwner) &&
        recording &&
        recordingNote === session.documentId &&
        recordingId === session.clientRecordingId
      )
        publishLevels(null);
    },
    onAudioActivity(id) {
      if (!flowOwner || !current(flowOwner) || !recording || recordingId !== id) return;
      noteActivity();
    },
    onSilence(id) {
      if (!flowOwner || !current(flowOwner) || !recording || recordingId !== id) return;
      options.log?.(
        "meetings: stopping after five minutes of observed silence on both audio sources",
      );
      mark("stop.requested", { reason: "silence", note: recordingNote });
      void finish(flowOwner, recordingEpoch).catch(report);
    },
    onRemoteStop(id) {
      if (!flowOwner || !current(flowOwner) || !recording || recordingId !== id) return;
      options.log?.("meetings: server reported recording_stopped; stopping capture");
      mark("stop.requested", { reason: "server", note: recordingNote });
      void finish(flowOwner, recordingEpoch).catch(report);
    },
    onUploadWarning(warning, error) {
      if (!flowOwner || !current(flowOwner) || !recording) return;
      const reason = error instanceof ChunkUploadError ? error.errorCode : undefined;
      if (warning && !markedBlocked) {
        markedBlocked = true;
        mark("transcription.blocked", { reason: reason ?? "upload_failed", note: recordingNote });
      }
      const next = !warning
        ? undefined
        : reason === "transcription_not_configured"
          ? "Transcription paused — reconnect Builder.io in Settings. Audio is kept."
          : "Transcription is retrying";
      if (transcriptionWarning === next) return;
      transcriptionWarning = next;
      void draw();
    },
    onAudioLevels(levels) {
      if (
        !flowOwner ||
        !current(flowOwner) ||
        !recording ||
        recordingNote !== levels.documentId ||
        recordingId !== levels.clientRecordingId
      )
        return;
      publishLevels(levels);
    },
    onRecordingNote(id) {
      if (!flowOwner || !current(flowOwner)) return;
      clearLive();
      recordingNote = id;
      liveNote = { title: "Meeting Notes", segments: [], phase: "loading" };
      options.onRecordingNote?.(id);
    },
    onRecordingSession(session) {
      if (
        !flowOwner ||
        !current(flowOwner) ||
        session.documentId !== recordingNote ||
        !session.clientRecordingId
      )
        return;
      if (timingDeniedRecordingId !== session.clientRecordingId)
        timingDeniedRecordingId = undefined;
      recordingId = session.clientRecordingId;
      widgetTranscript = new MeetingWidgetTranscript(session);
    },
    onRecoveryNeeded() {
      if (flowOwner && current(flowOwner)) {
        pendingFinish = true;
        recording = false;
        clearCallEnd();
        clearInactivity();
        clearLive();
        void draw();
      }
    },
    onNoteCreated: (id) => {
      // Taking notes must not throw the full window over the call: navigate the hidden window and
      // leave it hidden. Only a press on "Open note" reveals it.
      if (flowOwner && current(flowOwner)) options.openNote(id, { reveal: false });
    },
    onState(state) {
      if (!flowOwner || !current(flowOwner)) return;
      recording = state === "recording" || state === "stopping";
      mark(`recording.${state}`, { note: recordingNote });
      const hadLiveNote = recordingNote !== undefined;
      // A recording that has just started is activity: the quiet period counts from here.
      if (state === "recording") noteActivity();
      if (state === "stopping") {
        clearCallEnd();
        clearInactivity();
        if (liveTimer) clearTimeout(liveTimer);
        liveTimer = undefined;
        liveAbort?.abort();
        liveAbort = undefined;
        recordingId = undefined;
        publishLevels(null);
      }
      if (state === "ready" || state === "disabled" || state === "error") {
        clearCallEnd();
        clearInactivity();
        recordingCall = undefined;
        recordingCallPlatform = undefined;
        clearLive();
        recordingEpoch++;
        if (state !== "error") pendingFinish = false;
      }
      // The original keeps the nub up when transcription errors, swapping the capture indicator for a
      // spinner and adding the pill's `!` badge (nub 6959-6972, 6025-6033, 8345-8346); hiding it here
      // is the "widget disappeared mid-call" report. clearLive() drops the note, so this is decided from
      // the note that was live when the error arrived.
      transcriptionWarning = state === "error" && hadLiveNote ? "Transcription stopped" : undefined;
      options.onState?.(state);
      if (state === "recording") {
        void refreshLiveNote().catch(report);
      }
      void draw();
    },
  });
  const detection = createMeetingDetection({
    session: options.session,
    identity: (session) => readMeetingIdentity(session, origin),
    permissionGranted: options.detectionPermissionGranted ?? options.permissionGranted,
    notificationLeadSeconds: () => preferences.notificationLeadSeconds,
    onError: report,
    createHelper:
      options.createDetectionHelper ??
      (() => createDetectionHelper(options.executable, options.stateDir)),
    isRecordingKey(key) {
      if (!recording && !captureStarting) return false;
      if (recordingCall !== undefined) return key === recordingCall;
      return recordingCallPlatform !== undefined && platformFromKey(key) === recordingCallPlatform;
    },
    onNotice(notice) {
      if (!current()) return;
      if (notice.event.source !== "calendar") {
        const key = sourceKey(notice.event);
        if (key) {
          if (!activeCalls.has(key)) mark("call.detected", { call: key });
          activeCalls.add(key);
          if (recording || captureStarting) {
            if (recordingCall === undefined) {
              if (!recordingCallPlatform || platformFromKey(key) === recordingCallPlatform) {
                recordingCall = key;
              }
            }
          }
          if (
            recordingCall === key ||
            (recordingCall === undefined &&
              recordingCallPlatform !== undefined &&
              platformFromKey(key) === recordingCallPlatform)
          )
            clearCallEnd();
        }
      }
      if (!current()) return;
      const callNotice = notice.event.source !== "calendar";
      if (callNotice) localSpeech?.warm(preferences.systemAudio ? 2 : 1);
      const configuredCooldown = options.callNoticeCooldownMs;
      const cooldown =
        configuredCooldown !== undefined &&
        Number.isFinite(configuredCooldown) &&
        configuredCooldown >= 0
          ? configuredCooldown
          : 120_000;
      const suppressed = () => {
        const reason =
          recording || captureStarting
            ? "recording"
            : pendingFinish
              ? "finishing"
              : (noticeBlocked(notice.event) ??
                (callNotice &&
                lastCallNoticeAt !== undefined &&
                Date.now() - lastCallNoticeAt < cooldown
                  ? "cooldown"
                  : undefined));
        if (reason)
          mark("offer.suppressed", {
            reason,
            source: notice.event.source,
            platform: notice.event.platform,
          });
        return reason !== undefined;
      };
      if (suppressed()) return;
      clearCallNoticeTimer();
      if (pendingNotice && pendingNotice !== notice) surfaces?.hideNotice();
      pendingNotice = notice;
      const present = () => {
        if (!current() || pendingNotice !== notice || suppressed()) return;
        const presentationOwner = owner;
        const selectedCalendars = preferences.calendarIds;
        const now = Date.now();
        const nearby =
          notice.event.source === "calendar"
            ? undefined
            : calendarSnapshot.findLast((event) => {
                if (event.notificationEligible !== true) return false;
                if (
                  selectedCalendars !== null &&
                  !selectedCalendars.includes(String(event.calendarId))
                )
                  return false;
                const rawStart = event.scheduledStart ?? event.scheduled_start;
                const rawEnd = event.scheduledEnd ?? event.scheduled_end;
                const start = typeof rawStart === "string" ? Date.parse(rawStart) : NaN;
                const end = typeof rawEnd === "string" ? Date.parse(rawEnd) : NaN;
                return (
                  Number.isFinite(start) &&
                  Number.isFinite(end) &&
                  start >= now - 15 * 60_000 &&
                  ((start <= now && now <= end) || (start > now && start <= now + 90_000))
                );
              });
        const meeting = (notice.event.meeting ?? nearby) as
          | {
              title?: unknown;
              scheduledStart?: unknown;
              scheduled_start?: unknown;
              scheduledEnd?: unknown;
              scheduled_end?: unknown;
              joinUrl?: unknown;
              join_url?: unknown;
            }
          | undefined;
        if (notice.event.source !== "calendar" && meeting) callMeetings.set(notice, { ...meeting });
        const detectedApp = notificationApplicationId(notice.event);
        const platform = notice.event.platform;
        const appName =
          notificationApplicationLabel(detectedApp) ??
          (typeof platform === "string" ? callAppNames[platform] : undefined);
        const heading =
          appName === "Slack"
            ? "Huddle detected"
            : appName === "FaceTime" || appName === "WhatsApp"
              ? "Call detected"
              : "Meeting detected";
        const title = typeof meeting?.title === "string" ? meeting.title : heading;
        const start = meeting?.scheduledStart ?? meeting?.scheduled_start;
        const end = meeting?.scheduledEnd ?? meeting?.scheduled_end;
        const phase =
          typeof start === "string" && Date.parse(start) > Date.now() ? "upcoming" : "started";
        void surfaces
          ?.showAskToRecord(
            title,
            phase,
            typeof start === "string" ? Date.parse(start) : undefined,
            noticeTimeRange(start, end, options.locale) ?? appName,
            notice.event.source === "calendar",
            typeof meeting?.title === "string" ? meeting.title.trim() : "",
            joinAppName(meeting?.joinUrl ?? meeting?.join_url),
            joinLink(meeting?.joinUrl ?? meeting?.join_url),
            // A known application id lets the notice read its own icon and offer
            // `Turn off notifications for <app>`; older detector events only name a platform.
            detectedApp ??
              (typeof notice.event.browserBundleId === "string"
                ? notice.event.browserBundleId
                : typeof platform === "string" && callAppNames[platform]
                  ? platform
                  : undefined),
          )
          .then(() => {
            mark("offer.shown", { source: notice.event.source, platform });
            if (callNotice && current(presentationOwner) && pendingNotice === notice)
              lastCallNoticeAt = Date.now();
          })
          .catch(report);
      };
      const configured = options.callNoticeDelayMs;
      const delay =
        configured !== undefined &&
        Number.isFinite(configured) &&
        configured >= 0 &&
        configured <= 2_147_483_647
          ? configured
          : 2000;
      if (notice.event.source === "calendar" || delay === 0) present();
      else {
        const run = owner;
        callNoticeTimer = setTimeout(() => {
          callNoticeTimer = undefined;
          void notice
            .authorize()
            .then(() => {
              if (current(run)) present();
            })
            .catch((error) => {
              if (current(run) && pendingNotice === notice) report(error);
            });
        }, delay);
        callNoticeTimer.unref();
      }
    },
    onEnd(notice) {
      if (!current()) return;
      const key = sourceKey(notice.event);
      if (key) {
        mark("call.ended", { call: key });
        activeCalls.delete(key);
      }
      if (pendingNotice && sourceKey(pendingNotice.event) === sourceKey(notice.event)) {
        pendingNotice = undefined;
        clearCallNoticeTimer();
        surfaces?.hideNotice();
      }
      const matchesRecording =
        key !== undefined &&
        (recordingCall !== undefined
          ? key === recordingCall
          : recordingCallPlatform !== undefined && platformFromKey(key) === recordingCallPlatform);
      if (!matchesRecording || (!recording && !captureStarting)) return;
      clearCallEnd();
      const run = owner;
      const version = recordingEpoch;
      const expectedCall = recordingCall;
      const expectedPlatform = recordingCallPlatform;
      callEndTimer = setTimeout(() => {
        callEndTimer = undefined;
        if (
          !current(run) ||
          recordingEpoch !== version ||
          recordingCall !== expectedCall ||
          recordingCallPlatform !== expectedPlatform
        )
          return;
        options.log?.("meetings: the recorded call ended; stopping after the grace period");
        mark("stop.requested", { reason: "call-ended", note: recordingNote });
        void finish(run, version).catch(report);
      }, CALL_END_GRACE_MS);
      callEndTimer.unref();
    },
    onAbstain(event) {
      if (pendingNotice && sourceKey(pendingNotice.event) === sourceKey(event)) {
        pendingNotice = undefined;
        clearCallNoticeTimer();
        surfaces?.hideNotice();
      }
    },
    onClear(reason) {
      mark("detection.disabled", {
        reason: disposed ? "shutdown" : pausingDetection ? "notices-off" : reason,
      });
      activeCalls.clear();
      clearCallEnd();
      pendingNotice = undefined;
      clearCallNoticeTimer();
      surfaces?.hideNotice();
      if (reason === "revoked" && !pausingDetection && !disposed && owner && !detection.owner())
        void revoke().catch(report);
    },
  });
  const enableDetection = async () => {
    try {
      await detection.enable();
    } catch (error) {
      mark("detection.disabled", {
        reason: "failed",
        error: error instanceof Error ? error.message : "unknown",
      });
      throw error;
    }
    mark("detection.enabled");
  };
  const single = (
    kind: "start" | "finish" | "new-note",
    action: () => Promise<void>,
  ): Promise<void> => {
    const same = operations.get(kind);
    if (same) return same;
    const otherCapture = operations.get(kind === "start" ? "finish" : "start");
    if (kind !== "new-note" && otherCapture) {
      if (kind === "finish") return otherCapture.then(() => single(kind, action));
      return Promise.reject(new Error("A meeting capture operation is already in progress"));
    }
    const work = action();
    operations.set(kind, work);
    void work
      .finally(() => {
        if (operations.get(kind) === work) operations.delete(kind);
      })
      .catch(() => {});
    return work;
  };
  const startRecording = (expected = owner) =>
    single("start", async () => {
      if (pendingFinish) throw new Error("Retry finishing the previous recording first");
      if (recording) throw new Error("A meeting is already recording");
      const run = await authorize(expected);
      const notice = pendingNotice;
      if (!(await options.permissionGranted({ systemAudio: preferences.systemAudio })))
        throw new Error("Meeting capture permission required");
      await authorize(run);
      await notice?.authorize();
      await authorize(run);
      assertCurrent(run);
      if (notice && notice !== pendingNotice) throw new Error("Meeting notice expired");
      recordingEpoch++;
      const noticeMeeting =
        notice?.event.source === "calendar"
          ? (notice.event.meeting as Record<string, unknown> | undefined)
          : notice
            ? callMeetings.get(notice)
            : undefined;
      const hintedPlatform = joinPlatform(noticeMeeting?.joinUrl ?? noticeMeeting?.join_url);
      recordingCallPlatform = hintedPlatform;
      const matchingActive =
        hintedPlatform !== undefined
          ? [...activeCalls].find((candidate) => platformFromKey(candidate) === hintedPlatform)
          : undefined;
      recordingCall =
        notice?.event.source !== "calendar" && notice
          ? sourceKey(notice.event)
          : (matchingActive ??
            (activeCalls.size === 1 ? activeCalls.values().next().value : undefined));

      pendingNotice = undefined;
      clearCallNoticeTimer();
      surfaces?.hideNotice(true);
      try {
        captureStarting = true;
        flowOwner = run;
        const meeting =
          notice?.event.source === "calendar"
            ? (notice.event.meeting as Record<string, unknown>)
            : notice
              ? callMeetings.get(notice)
              : undefined;
        const title =
          options.newNoteTitle?.slice(0, 500) ??
          (typeof meeting?.title === "string" ? meeting.title.slice(0, 500) : "");
        const linkedNote =
          typeof meeting?.id === "string" && options.calendarNoteFor
            ? await options.calendarNoteFor(meeting.id).catch(report)
            : undefined;
        assertCurrent(run);
        if (linkedNote && flow.startForNote) await flow.startForNote(linkedNote, run.identity);
        else await flow.startNew(title, run.identity);
      } catch (error) {
        // A failed attempt remains actionable, without automatically repeating a write.
        if (notice && current(run)) {
          try {
            await notice.authorize();
            assertCurrent(run);
            pendingNotice = notice;
            const meeting = (notice.event.meeting ?? callMeetings.get(notice)) as
              | {
                  title?: unknown;
                  scheduledStart?: unknown;
                  scheduled_start?: unknown;
                  joinUrl?: unknown;
                  join_url?: unknown;
                }
              | undefined;
            const rawStart = meeting?.scheduledStart ?? meeting?.scheduled_start;
            const startsAt = typeof rawStart === "string" ? Date.parse(rawStart) : undefined;
            await surfaces?.showAskToRecord(
              typeof meeting?.title === "string"
                ? meeting.title
                : "Recording could not start. Try again?",
              startsAt !== undefined && startsAt > Date.now() ? "upcoming" : "started",
              startsAt,
              undefined,
              notice.event.source === "calendar",
              typeof meeting?.title === "string" ? meeting.title.trim() : "",
              joinAppName(meeting?.joinUrl ?? meeting?.join_url),
              joinLink(meeting?.joinUrl ?? meeting?.join_url),
              notificationApplicationId(notice.event),
            );
          } catch {
            /* An ended or revoked notice must not return. */
          }
        }
        throw error;
      } finally {
        if (current(run) && flowOwner === run) captureStarting = false;
      }
    });
  const finish = (expected = owner, version?: number) =>
    single("finish", async () => {
      const run = expected;
      assertCurrent(run);
      if (version !== undefined && recordingEpoch !== version) return;
      clearCallEnd();
      clearInactivity();
      try {
        await flow.stop();
        pendingFinish = false;
        surfaces?.hideNotice();
      } catch (error) {
        if (current(run) && isConfirmedRevocation(error)) {
          await revoke();
          throw error;
        }
        if (current(run)) {
          recording = false;
          pendingFinish = true;

          await draw();
        }
        throw error;
      }
    });
  const newNote = (expected = owner, title = options.newNoteTitle?.slice(0, 500) ?? "") =>
    single("new-note", async () => {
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
      options.openNote(id, { reveal: false });
    });
  const silenceDetectedApp = async (appId: string, run: Owner) => {
    await authorize(run);
    assertCurrent(run);
    if (!isKnownNotificationApplicationId(appId)) return;
    if (notificationPreferences.silencedAppIds.includes(appId)) return;
    // The adapter's revision check can lose a race with another write; one retry is enough, because a
    // second stale revision means someone else is still writing.
    for (let attempt = 0; attempt < 2; attempt++) {
      const result = await notificationAdapter.updateNotificationPreferences(
        {
          expectedRevision: preferenceRevision,
          silencedAppIds: [...notificationPreferences.silencedAppIds, appId],
        },
        () => current(run) && !disposed,
      );
      if (result.status === "ok") {
        options.log?.("meetings: notifications silenced for the detected app");
        return;
      }
      if (result.status !== "stale_revision") return;
    }
  };
  const safe = (action: () => Promise<unknown>) => () => {
    void action().catch(report);
  };
  const initializePreferences = async (): Promise<Owner> => {
    if (revoking) await revoking;
    if (disposed) throw new MeetingIdentityRevokedError();
    if (preferenceOwner) return authorizePreferences(preferenceOwner);
    if (initializingPreferences) return initializingPreferences;
    const token = epoch;
    const work = settingsTransaction(async () => {
      const session = options.session();
      const identity = await readMeetingIdentity(session, origin);
      if (disposed || token !== epoch || options.session() !== session)
        throw new MeetingIdentityRevokedError();
      const store =
        options.preferencesStore?.(identity) ??
        (options.stateDir
          ? createMeetingPreferencesStore(options.stateDir, options.origin, identity)
          : undefined);
      const validateLoad = async () => {
        if (disposed || token !== epoch || options.session() !== session)
          throw new MeetingIdentityRevokedError();
        if ((await readMeetingIdentity(session, origin)) !== identity)
          throw new MeetingIdentityRevokedError();
        if (disposed || token !== epoch || options.session() !== session)
          throw new MeetingIdentityRevokedError();
      };
      const savedV2 = store?.loadV2
        ? await store.loadV2(validateLoad)
        : migrateMeetingPreferences(store ? await store.load() : defaultMeetingPreferences());
      await validateLoad();
      const run = { session, identity, epoch: token };
      preferenceOwner = run;
      preferenceStore = store;
      preferences = legacyPreferences(savedV2);
      notificationPreferences = savedV2;
      preferenceRevision = NodeCrypto.randomUUID();
      return run;
    });
    initializingPreferences = work;
    try {
      return await work;
    } finally {
      if (initializingPreferences === work) initializingPreferences = undefined;
    }
  };
  const authorizePreferences = async (run: Owner): Promise<Owner> => {
    const valid = () =>
      !disposed &&
      preferenceOwner === run &&
      run.epoch === epoch &&
      options.session() === run.session;
    try {
      if (!valid()) throw new MeetingIdentityRevokedError();
      const identity = await readMeetingIdentity(run.session, origin);
      if (!valid() || identity !== run.identity) throw new MeetingIdentityRevokedError();
      return run;
    } catch (error) {
      if (!disposed && preferenceOwner === run && isConfirmedRevocation(error)) await revoke();
      throw error;
    }
  };
  const enable = async () => {
    if (disposed) throw new Error("Meeting desktop disposed");
    if (revoking) await revoking;
    if (disposed) throw new Error("Meeting desktop disposed");
    if (owner) {
      const run = await authorize();
      if (noticesEnabled() && !detection.owner()) {
        await enableDetection();
        await authorize(run);
        if (calendarSnapshot.length > 0 && current(run)) {
          await updateCalendar(calendarSnapshot, run);
        }
      }
      return;
    }
    if (enabling) return enabling;
    const token = epoch;
    const work = (async () => {
      const run = await initializePreferences();
      await authorizePreferences(run);
      const savedV2 = notificationPreferences;
      if (disposed || token !== epoch || options.session() !== run.session)
        throw new MeetingIdentityRevokedError();
      if (
        (savedV2.scheduledNotifications || savedV2.detectedNotifications) &&
        !(await (options.detectionPermissionGranted ?? options.permissionGranted)())
      ) {
        mark("detection.disabled", { reason: "permission" });
        throw new Error("Meeting detection permission required");
      }
      if (disposed || token !== epoch || options.session() !== run.session)
        throw new MeetingIdentityRevokedError();
      owner = run;
      try {
        await authorize(run);
        assertCurrent(run);
        surfaces = options.createSurfaces({
          isOwnerCurrent: () => current(run),
          callDetectedFor: (joinUrl) => {
            const platform = joinPlatform(joinUrl);
            return (
              platform !== undefined &&
              [...activeCalls].some((key) => platformFromKey(key) === platform)
            );
          },
          actions: {
            newNote: safe(() => newNote(run)),
            startRecording: safe(async () => {
              try {
                await startRecording(run);
              } catch (error) {
                if (current(run)) await surfaces?.recordingStartFailed?.();
                throw error;
              }
            }),
            stopRecording: safe(() => {
              mark("stop.requested", { reason: "user", note: recordingNote });
              return finish(run);
            }),
            // "I'm still here": the person answered, so the quiet period restarts.
            inactivityKeep: safe(async () => {
              await authorize(run);
              assertCurrent(run);
              inactivityWarning = null;
              noteActivity();
              await draw();
            }),
            // "Resume" after an auto-stop starts a fresh recording for the same note.
            inactivityResume: safe(async () => {
              await authorize(run);
              assertCurrent(run);
              const note = inactivityStoppedNote;
              inactivityStop = null;
              inactivityStoppedNote = undefined;
              await draw();
              if (note) await startRecordingNote(note);
              else await startRecording(run);
            }),
            inactivityDismiss: safe(async () => {
              inactivityStop = null;
              inactivityStoppedNote = undefined;
              await draw();
            }),
            openNotes: safe(async () => {
              await authorize(run);
              assertCurrent(run);
              if (recordingNote) options.openNote(recordingNote);
              else options.openNotes();
            }),
            // `Turn off notifications for <app>` on a detected notice. The original appends the trigger
            // to `silencedAppIdsForImpromptuNotifications` (main index.js 157641-157647,
            // `turn_off_notifications_for_app`), which is why the notice disappears with it.
            silenceDetectedApp: (appId: string) => {
              // `safe` drops arguments, and this action needs the application id.
              void silenceDetectedApp(appId, run).catch(report);
            },
            offerClosed: (reason) =>
              mark(`offer.${reason}`, {
                source: pendingNotice?.event.source,
                platform: pendingNotice?.event.platform,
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
              if (event)
                void newNote(run, options.newNoteTitle ?? event.title.slice(0, 500)).catch(report);
              else if (current(run))
                report(new Error("This meeting changed. Refresh the calendar."));
            },
            ...(options.openQuickChat
              ? {
                  openQuickChat: safe(async () => {
                    await authorize(run);
                    assertCurrent(run);
                    options.openQuickChat!();
                  }),
                }
              : {}),
            ...(options.submitQuickChat
              ? {
                  submitQuickChat: async (prompt: string) => {
                    await authorize(run);
                    assertCurrent(run);
                    if (!prompt.trim() || prompt.length > 4000)
                      throw new Error("Invalid quick chat prompt");
                    await options.submitQuickChat!(prompt);
                    assertCurrent(run);
                  },
                }
              : {}),
          },
        });
        if (noticesEnabled()) await enableDetection();
        else mark("detection.disabled", { reason: "notices-off" });
        await authorize(run);
        assertCurrent(run);
        void flow.recover?.(run.identity);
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
    const snapshot = meetings.map((event) => ({ ...event }));
    calendarSnapshot = snapshot;
    const selected = preferences.calendarIds;
    const visible =
      selected === null
        ? snapshot
        : snapshot.filter(
            (event) => typeof event.calendarId === "string" && selected.includes(event.calendarId),
          );
    if (detection.owner()) {
      const eligible = (notificationPreferences.scheduledNotifications ? visible : [])
        .filter((event) => event.notificationEligible === true)
        .map(({ notificationEligible: _eligibility, ...event }) => event);
      await detection.updateCalendar(eligible);
      await authorize(run);
      if (calendarSnapshot !== snapshot) return;
      const notice = pendingNotice;
      if (notice?.event.source === "calendar") {
        const meeting = notice.event.meeting as Record<string, unknown> | undefined;
        if (!eligible.some((event) => event.id === meeting?.id)) {
          pendingNotice = undefined;
          clearCallNoticeTimer();
          surfaces?.hideNotice();
        }
      }
    }
    await authorize(run);
    assertCurrent(run);
    if (calendarSnapshot !== snapshot) return;
    upcoming = visible.flatMap((event) =>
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
        identity: (session) => readMeetingIdentity(session, origin),
        origin,
        now: Date.now,
        ...(calendarAbort ? { signal: calendarAbort.signal } : {}),
      });
      await authorize(run);
      await updateCalendar(meetings, run);
    })().catch(async (error) => {
      // Keep cached scheduled notifications armed during transient backend disconnects;
      // only a confirmed account revocation clears the calendar snapshot.
      if (expected && current(expected) && isConfirmedRevocation(error)) {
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
  const startRecordingNote = (
    id: string,
    _meeting?: Record<string, unknown>,
    startupCurrent: () => boolean = () => true,
  ) =>
    single("start", async () => {
      const assertStartupCurrent = () => {
        let current: boolean;
        try {
          current = startupCurrent();
        } catch {
          current = false;
        }
        if (!current) throw new Error("Meeting session changed");
      };
      assertStartupCurrent();
      if (pendingFinish) throw new Error("Retry finishing the previous recording first");
      if (recording) throw new Error("A meeting is already recording");
      const run = await authorize();
      assertStartupCurrent();
      const permitted = await options.permissionGranted({ systemAudio: preferences.systemAudio });
      assertStartupCurrent();
      if (!permitted) throw new Error("Meeting capture permission required");
      await authorize(run);
      assertStartupCurrent();
      if (!flow.startForNote) throw new Error("Calendar capture unavailable");

      recordingEpoch++;
      const hintedPlatform = joinPlatform(_meeting?.joinUrl ?? _meeting?.join_url);
      recordingCallPlatform = hintedPlatform;
      const matchingActive =
        hintedPlatform !== undefined
          ? [...activeCalls].find((candidate) => platformFromKey(candidate) === hintedPlatform)
          : undefined;
      recordingCall =
        matchingActive ?? (activeCalls.size === 1 ? activeCalls.values().next().value : undefined);
      pendingNotice = undefined;
      clearCallNoticeTimer();
      surfaces?.hideNotice();
      flowOwner = run;
      captureStarting = true;
      try {
        await flow.startForNote(id, run.identity, startupCurrent);
      } finally {
        if (current(run) && flowOwner === run) captureStarting = false;
      }
    });
  function legacyPreferences(value: MeetingPreferencesV2): MeetingPreferences {
    return parseMeetingPreferences({
      version: 1,
      autoDetect: value.autoDetect,
      notificationLeadSeconds: value.notificationLeadSeconds,
      systemAudio: value.systemAudio,
      calendarIds: value.calendarIds,
    });
  }
  function settingsTransaction<T>(work: () => Promise<T>): Promise<T> {
    const pending = settingsQueue.catch(() => {}).then(work);
    settingsQueue = pending.then(
      () => {},
      () => {},
    );
    return pending;
  }
  async function persistPreferences(next: MeetingPreferencesV2, validate: () => Promise<void>) {
    await validate();
    const run = owner;
    const store = preferenceStore;
    if (store?.saveV2) await store.saveV2(next, validate);
    else if (store) {
      // Legacy injected stores cannot persist an independent notification schema.
      if (
        next.scheduledNotifications !== next.autoDetect ||
        next.detectedNotifications !== next.autoDetect ||
        next.silencedAppIds.length
      )
        throw new Error("Notification settings storage unavailable");
      await store.save(legacyPreferences(next), validate);
    }
    await validate();
    notificationPreferences = migrateMeetingPreferences(next);
    preferences = legacyPreferences(next);
    preferenceRevision = NodeCrypto.randomUUID();
    if (pendingNotice && !noticeAllowed(pendingNotice.event)) {
      pendingNotice = undefined;
      clearCallNoticeTimer();
      surfaces?.hideNotice();
    }
    // Preferences can be edited before activation; never start native work on that path.
    if (!current(run)) return;
    if (!noticesEnabled() && detection.owner()) {
      pausingDetection = true;
      try {
        await detection.disable();
      } finally {
        pausingDetection = false;
      }
    } else if (noticesEnabled() && !detection.owner()) {
      await enableDetection();
    }
    await validate();
    await updateCalendar(calendarSnapshot, run);
    await validate();
  }
  const notificationAdapter = createNotificationPreferencesAdapter({
    transaction: settingsTransaction,
    async authorize() {
      const run = await initializePreferences();
      await authorizePreferences(run);
      return async () => {
        await authorizePreferences(run);
      };
    },
    read: () => ({ preferences: notificationPreferences, revision: preferenceRevision }),
    persist: persistPreferences,
    ...(options.notificationAuthentication
      ? { authentication: options.notificationAuthentication }
      : {}),
  });
  return {
    enable,
    isEnabled: () => current(),
    isDetecting: () => current() && !!detection.owner(),
    /** Current audio-source preference; the desktop host forwards it to a recording demand. */
    captureSources: () => ({ systemAudio: preferences.systemAudio }),
    /** Recording flags for the tray: a failed finish needs a retry, not a stop. */
    recordingState: () => ({ recording, pendingFinish }),
    async preferences(): Promise<MeetingPreferences> {
      await authorize();
      return parseMeetingPreferences(preferences);
    },
    async updatePreferences(input: unknown): Promise<MeetingPreferences> {
      const next = parseMeetingPreferences(input);
      const run = await authorize();
      return settingsTransaction(async () => {
        await authorize(run);
        const masterChanged = next.autoDetect !== preferences.autoDetect;
        await persistPreferences(
          {
            ...notificationPreferences,
            ...next,
            version: 2,
            ...(masterChanged
              ? { scheduledNotifications: next.autoDetect, detectedNotifications: next.autoDetect }
              : {}),
          },
          async () => {
            await authorize(run);
          },
        );
        return parseMeetingPreferences(preferences);
      });
    },
    ...notificationAdapter,
    startRecording: () => startRecording(),
    startRecordingNote,
    finish: (reason: "user" | "quit" = "user") => {
      mark("stop.requested", { reason, note: recordingNote });
      return finish();
    },
    systemWillSleep: () => {
      if (!recording) return Promise.resolve();
      mark("stop.requested", { reason: "sleep", note: recordingNote });
      return finish();
    },
    refreshLiveNote,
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
    /** Hide floating controls while the main window is focused; audio keeps recording. */
    setAppFocused(focused: boolean) {
      if (!current()) return;
      options.log?.(`meetings: main window ${focused ? "focused" : "blurred"}`);
      surfaces?.setAppFocused?.(focused);
    },
    async sampleCorner(point: { x: number; y: number }, now: number) {
      if (!current()) return;
      await surfaces?.sampleCorner(point, now);
    },
    dispose() {
      // Tear down windows and detection WITHOUT revoking: revocation discards the
      // recording spool and is for an account boundary only. Quit must leave an
      // unuploaded spool for recovery (oracle-change 11/4 05:30: native-qa saw it
      // deleted on quit).
      disposing ??= (async () => {
        mark("shutdown", { recording, note: recordingNote });
        disposed = true;
        clearCallEnd();
        clearInactivity();
        try {
          await flow.dispose();
        } finally {
          surfaces?.revoke();
          surfaces = undefined;
          await detection.dispose();
        }
      })();
      return disposing;
    },
  };
}
