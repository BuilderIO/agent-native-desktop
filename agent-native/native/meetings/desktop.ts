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
  readMeetingRecordingStatus,
  LiveMeetingNoteAccessLostError,
  RecordingTimingAccessDeniedError,
  RecordingTimingUnavailableError,
  type LiveMeetingNote,
  type RecordingStopReason,
} from "./live-note.ts";
import { TranscribingPolicyRefused, type TranscribingPolicyNotice } from "./transcribing-policy.ts";
import { readMeetingCalendar } from "./calendar-source.ts";
import type { VoiceSession } from "../dictation/flow.ts";
import {
  readMeetingIdentity,
  MeetingIdentityRefusedError,
  MeetingIdentityRevokedError,
} from "./identity.ts";
import { createMeetingFlow, verifyMeetingNote, type MeetingState } from "./flow.ts";
import { createLocalSpeechPool } from "./meeting-local-stream.ts";
import {
  ChunkUploadError,
  isMeetingSyncRetryable,
  isPermanentChunkConflict,
  TRANSCRIPT_SYNC_RETRY_MS,
  uploadRetryDelayMs,
  type RecordingFinishIntent,
} from "./meeting-chunk-recording.ts";
import { MeetingWidgetTranscript } from "./meeting-widget-transcript.ts";
import { REMOTE_SILENCE_MS, type MeetingAudioLevels } from "./audio-levels.ts";
import {
  createMeetingDetection,
  createDetectionHelper,
  type DetectionNotice,
  calendarSignature,
  detectionKeyFor,
} from "./detection.ts";
import {
  type MeetingSurfaces,
  type MeetingSurfacesOptions,
  type MeetingItem,
  type OffRecordAction,
  type OffRecordNotice,
  type RecordingOffer,
} from "./surfaces.ts";

type InactivityOutcome = {
  notice: { id: string; minutes: number };
  noteId: string;
  owner: Owner;
  detection: DetectionNotice | undefined;
};

type OffRecordSession = {
  notice: OffRecordNotice;
  owner: Owner;
  noteId: string;
  recordingId: string;
  version: number;
  call: string | null | undefined;
  joinUrl: string | undefined;
  eventId: string | undefined;
  timeout?: ReturnType<typeof setTimeout>;
  callEnd?: ReturnType<typeof setTimeout>;
  ready?: true;
  responding?: true;
  keepAfterResponse?: true;
};

type FlowOptions = Parameters<typeof createMeetingFlow>[0];
type OptionalFlowMethod =
  | "startForNote"
  | "recover"
  | "interruptStartup"
  | "holdOffRecord"
  | "releaseOffRecord"
  | "prepareForcedQuit"
  | "cancelForcedQuit";
type Flow = Omit<ReturnType<typeof createMeetingFlow>, OptionalFlowMethod> &
  Partial<Pick<ReturnType<typeof createMeetingFlow>, OptionalFlowMethod>>;
type DetectionOptions = Parameters<typeof createMeetingDetection<VoiceSession>>[0];
export type DesktopMeetingOptions = Omit<
  FlowOptions,
  | "onState"
  | "onNoteCreated"
  | "onAudioLevels"
  | "onAudioLevelsCleared"
  | "onSilence"
  | "onRemoteSilence"
  | "onCaptureClosed"
  | "onTranscript"
  | "presentTranscribingPolicy"
> & {
  permissionGranted(
    sources?: { systemAudio: boolean },
    isCurrent?: () => boolean,
  ): Promise<boolean>;
  detectionPermissionGranted?(): Promise<boolean>;
  canAutoStartCapture?(sources: { systemAudio: boolean }): boolean;
  createDetectionHelper?: DetectionOptions["createHelper"];
  /** The Electron adapter supplies windows and a dedicated tray. */
  createSurfaces(
    options: Pick<MeetingSurfacesOptions, "actions" | "isOwnerCurrent"> & {
      callDetectedFor(joinUrl: string): boolean;
      captureBusy(offer?: DetectionNotice): boolean;
      authorizeOffer(offer: DetectionNotice): Promise<void>;
      canAutoStartOffer(offer: DetectionNotice): boolean;
    },
  ): MeetingSurfaces;
  createFlow?: (options: FlowOptions) => Flow;
  /** One line per lifecycle decision, so a vanished widget always says why. */
  log?(line: string): void;
  openNote(id: string, options?: { reveal?: boolean }): void;
  openNotes(): void;
  openSettings(): void;
  speakerTagsPermissionNeeded?(): boolean;
  setupSpeakerTags?(): void | Promise<void>;
  openNotificationSettings?(): void;
  /** Optional: the shell owns no product widget, so it no longer wires a Chat action here. */
  openQuickChat?(): void;
  submitQuickChat?(prompt: string): void | Promise<void>;
  onError(error: Error): void;
  onState?(state: MeetingState, reason?: "document_deleted" | RecordingFinishIntent): void;
  onRevoked?(): void;
  /** Null clears the previous recording's levels; mute remains unknown when unobserved. */
  onAudioLevels?(levels: MeetingAudioLevels | null): void;
  /** Defaults on; tests may supply their own calendar snapshots. */
  calendarPolling?: boolean;
  refreshCalendarOnUnlock?(): Promise<void>;
  /** Delay before a detected-call offer; the ordinary default is two seconds. */
  callNoticeDelayMs?: number;
  /** Minimum interval between presented detected-call offers. */
  callNoticeCooldownMs?: number;
  /** Supplied by the account rollout owner; absent uses the notice fallback. */
  compactCallOffers?: boolean;
  /** The app locale for notice times; absent uses the process locale. */
  locale?(): string | undefined;
  inactivityTimeouts?(): { warningMs?: number; autoStopMs?: number } | undefined;
  /** QA profiles use a tagged title; ordinary profiles default to an untitled note. */
  newNoteTitle?: string;
  /** The note linked to a calendar event, so a recording started from its offer keeps attendees. */
  calendarNoteFor?(eventId: string, expectedStart: string): Promise<string>;
  viewedCalendarEvent?(
    session: VoiceSession,
    identity: string,
  ): string | undefined | Promise<string | undefined>;
  calendarEventForNote?(
    id: string,
    session: VoiceSession,
    identity: string,
  ): Promise<string | undefined>;
  preferencesStore?(
    identity: string,
  ): Pick<ReturnType<typeof createMeetingPreferencesStore>, "load" | "save"> &
    Partial<Pick<ReturnType<typeof createMeetingPreferencesStore>, "loadV2" | "saveV2">>;
  /** Host policy only; absent means device-owner authentication is not enabled. */
  notificationAuthentication?: NotificationPreferencesBackend["authentication"];
};
type Owner = { session: VoiceSession; identity: string; epoch: number };
type RecordingIntent = "offer" | "open" | "fresh" | "manual";
type StartRequest =
  | readonly [Owner | undefined, RecordingIntent, DetectionNotice | undefined, boolean]
  | readonly [
      Owner | undefined,
      "note",
      string,
      Record<string, unknown> | undefined,
      () => boolean,
      (() => Promise<void>) | undefined,
      string | null | undefined,
      boolean,
      TranscribingPolicyNotice | undefined,
    ];
const sourceKey = detectionKeyFor;
const matchesCall = (
  event: Record<string, unknown>,
  key: string | undefined,
  call: string | null | undefined,
  joinUrl: string | undefined,
) =>
  key !== undefined &&
  (call !== undefined
    ? key === call
    : event.episodeId === undefined && callMatchesJoin(event, joinUrl));
export const CALL_END_GRACE_MS = 2000;
const calendarReminderFreshnessMs = 4 * 60_000;

const calendarEventId = (meeting: Record<string, unknown> | undefined) =>
  typeof meeting?.id === "string" && meeting.id ? meeting.id : undefined;

function calendarReminderExpired(notice: DetectionNotice) {
  const hideAt = notice.event.hideAt;
  return typeof hideAt === "number" && Number.isFinite(hideAt) && Date.now() >= hideAt;
}

function freshCalendarReminder(meeting: Record<string, unknown>) {
  const start = meeting.scheduledStart ?? meeting.scheduled_start;
  return typeof start === "string" && Date.now() < Date.parse(start) + calendarReminderFreshnessMs;
}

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
  const link = joinLink(value);
  if (!link) return;
  const url = new URL(link);
  if (url.port) return;
  const host = url.hostname.replace(/\.+$/, "");
  const isProviderHost = (domain: string) => host === domain || host.endsWith(`.${domain}`);
  if (host === "meet.google.com") return "meet";
  if (host === "teams.microsoft.com" || host === "teams.live.com") return "teams";
  if (["zoom.us", "zoom.com", "zoomgov.com"].some(isProviderHost)) return "zoom";
  if (["webex.com", "webex.us"].some(isProviderHost)) return "webex";
}
function callMatchesJoin(event: Record<string, unknown>, joinUrl: string | undefined): boolean {
  if (!joinUrl) return false;
  const platform = joinPlatform(joinUrl);
  if (!platform || event.platform !== platform) return false;
  if (event.source !== "browser") return true;
  const detectedUrl = joinLink(event.joinUrl);
  if (!detectedUrl) return event.episodeId === undefined;
  const detected = new URL(detectedUrl);
  const target = new URL(joinUrl);
  return (
    detected.origin === target.origin &&
    detected.pathname.replace(/\/+$/, "") === target.pathname.replace(/\/+$/, "")
  );
}
function speakerTarget(
  event: Record<string, unknown> | undefined,
  hasUnmatchedJoinLink: boolean,
): import("./router.ts").SpeakerTarget | undefined {
  if (!event) return;
  const { speakerPid: pid, speakerWindowId: windowId, platform, source } = event;
  if (
    typeof pid !== "number" ||
    !Number.isSafeInteger(pid) ||
    pid <= 0 ||
    typeof windowId !== "string" ||
    !/^\d{1,20}$/.test(windowId)
  )
    return;
  if (source === "native" && !hasUnmatchedJoinLink) {
    const bundleId = typeof event.bundleId === "string" ? event.bundleId.toLowerCase() : "";
    if (
      (platform === "zoom" && bundleId === "us.zoom.xos") ||
      (platform === "teams" && bundleId === "com.microsoft.teams2")
    )
      return { platform, bundleId, pid, windowId };
  }
  if (source !== "browser" || platform !== "meet") return;
  const bundleId =
    typeof event.browserBundleId === "string" ? event.browserBundleId.toLowerCase() : "";
  if (
    !/^com\.google\.chrome(?:\.beta)?(?:\.app\.kjgfgldnnfoeklkmfkjfagphfepbbdan)?$/.test(bundleId)
  )
    return;
  const joinUrl = joinLink(event.joinUrl);
  const documentId = event.speakerDocumentId;
  if (
    joinUrl &&
    joinPlatform(joinUrl) === "meet" &&
    typeof documentId === "string" &&
    /^\d{1,20}$/.test(documentId)
  )
    return { platform, bundleId, joinUrl, pid, windowId, documentId };
}
function joinAppName(value: unknown): string | undefined {
  const platform = joinPlatform(value);
  if (platform) return platform === "meet" ? "Meet" : callAppNames[platform];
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
 */
export function createMeetingDesktop(options: DesktopMeetingOptions) {
  const origin = new URL(options.origin).origin;
  let preferences = defaultMeetingPreferences();
  let preferenceStore:
    | ReturnType<NonNullable<DesktopMeetingOptions["preferencesStore"]>>
    | undefined;
  let notificationPreferences = migrateMeetingPreferences(preferences);
  let autoStartRevision = 0;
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
  let calendarRevision = 0;
  let epoch = 0,
    disposed = false;
  let disposing: Promise<void> | undefined;
  let owner: Owner | undefined;
  let flowOwner: Owner | undefined;
  let revoking: Promise<void> | undefined;
  let surfaces: MeetingSurfaces | undefined;
  let pendingNotice: DetectionNotice | undefined;
  let offerVersion = 0;
  let captureOffer: DetectionNotice | undefined;
  const offerCreations = new WeakMap<
    RecordingOffer,
    { clientCaptureId: string; noteId?: string }
  >();
  const callMeetings = new WeakMap<DetectionNotice, Record<string, unknown>>();
  const meetingFor = (notice: DetectionNotice) =>
    notice.event.source === "calendar"
      ? (notice.event.meeting as Record<string, unknown>)
      : callMeetings.get(notice);
  const currentCalendarMeeting = (meeting: Record<string, unknown>) => {
    const signature = calendarSignature(meeting);
    const selected = preferences.calendarIds;
    return calendarSnapshot.some(
      (event) =>
        event.notificationEligible === true &&
        (selected === null ||
          (typeof event.calendarId === "string" && selected.includes(event.calendarId))) &&
        calendarSignature(event) === signature,
    );
  };
  let callNoticeTimer: ReturnType<typeof setTimeout> | undefined;
  let lastCallNoticeAt: number | undefined;
  const clearCallNoticeTimer = () => {
    if (callNoticeTimer) clearTimeout(callNoticeTimer);
    callNoticeTimer = undefined;
  };
  let recording = false;
  let recordingSystemAudio = true;
  let pendingFinish = false;
  let finishRetryTimer: ReturnType<typeof setTimeout> | undefined;
  const clearFinishRetry = () => {
    if (finishRetryTimer) clearTimeout(finishRetryTimer);
    finishRetryTimer = undefined;
  };
  const activeCalls = new Map<string, DetectionNotice>();
  let recordingCall: string | null | undefined;
  const dismissedSpeakerTags = new Set<string>();
  let recordingJoinUrl: string | undefined;
  let recordingEventId: string | undefined;
  let recordingEventEnd: number | undefined;
  // Notes whose capture already stopped this session. An automatic calendar start must never
  // reopen the microphone on one of them; only an explicit start from the note can.
  const stoppedNotes = new Set<string>();
  let captureClosed = false;
  let startingNote: string | undefined;
  let replacingCall:
    | {
        version: number;
        key: string | null | undefined;
        joinUrl: string | undefined;
        ended: boolean;
      }
    | undefined;
  let callEndTimer: ReturnType<typeof setTimeout> | undefined;
  let expiredCallEpoch: number | undefined;
  const clearCallEnd = () => {
    if (callEndTimer) clearTimeout(callEndTimer);
    callEndTimer = undefined;
  };
  const mark = (event: string, detail: Record<string, unknown> = {}) =>
    options.log?.(meetingTimelineLine(event, detail));
  let transcriptionWarning: string | undefined;
  let markedBlocked = false;
  let inactivityWarning: { autoStopAt: number | null } | null = null;
  let inactivityStop: InactivityOutcome | undefined;
  let pendingInactivityStop: InactivityOutcome | undefined;
  let inactivityExpiry: ReturnType<typeof setTimeout> | undefined;
  let resumingInactivityStop: InactivityOutcome | undefined;
  let transcriptInactivityEnabled = false;
  let inactivityWarningTimer: ReturnType<typeof setTimeout> | undefined;
  let inactivityStopTimer: ReturnType<typeof setTimeout> | undefined;
  let recordingNote: string | undefined;
  let captureNote: string | undefined;
  let recordingId: string | undefined;
  let offRecord: OffRecordSession | undefined;
  const clearOffRecord = () => {
    clearTimeout(offRecord?.timeout);
    clearTimeout(offRecord?.callEnd);
    offRecord = undefined;
  };
  let timingDeniedRecordingId: string | undefined;
  let liveNote: LiveMeetingNote | undefined;
  let widgetTranscript: MeetingWidgetTranscript | undefined;
  let markedSavedTranscript = false;
  let markedInterim = false;
  let markedLocal = false;
  let liveOffset = 0;
  let liveTimer: ReturnType<typeof setTimeout> | undefined;
  let liveAbort: AbortController | undefined;
  let stopStatusWatch: (() => void) | undefined;
  let recheckRecordingPolicy: (() => void) | undefined;
  let policyPrompt: AbortController | undefined;
  let policyCallCurrent: (() => boolean) | undefined;
  let legacyStopStatus = false;
  let recordingPolicyAuthorized = false;
  const clearInactivity = () => {
    if (inactivityWarningTimer) clearTimeout(inactivityWarningTimer);
    if (inactivityStopTimer) clearTimeout(inactivityStopTimer);
    inactivityWarningTimer = undefined;
    inactivityStopTimer = undefined;
    inactivityWarning = null;
  };
  const clearInactivityStop = () => {
    if (inactivityExpiry) clearTimeout(inactivityExpiry);
    inactivityExpiry = undefined;
    inactivityStop = undefined;
  };
  const canTrackInactivity = () =>
    capturePhase === "recording" && !systemSleeping && !sleepStop && !forcedQuit;
  const armInactivity = () => {
    if (!canTrackInactivity()) return;
    const warned = inactivityWarning !== null;
    clearInactivity();
    const run = flowOwner;
    const noteId = recordingNote;
    const version = recordingEpoch;
    const { warningMs, autoStopMs } = options.inactivityTimeouts?.() ?? {};
    transcriptInactivityEnabled = !!(warningMs || autoStopMs);
    if (!run || !noteId) return;
    const valid = () =>
      current(run) &&
      canTrackInactivity() &&
      recordingEpoch === version &&
      recordingNote === noteId;
    const autoStopAt = autoStopMs ? Date.now() + autoStopMs : null;
    if (autoStopMs) {
      inactivityStopTimer = setTimeout(() => {
        if (!valid() || operations.has("finish")) return;
        mark("stop.requested", { reason: "quiet", note: noteId });
        pendingInactivityStop = {
          notice: { id: String(version), minutes: Math.round(autoStopMs / 60_000) },
          noteId,
          owner: run,
          detection: typeof recordingCall === "string" ? activeCalls.get(recordingCall) : undefined,
        };
        void finish(run, version).catch(report);
      }, autoStopMs);
      inactivityStopTimer.unref();
    }
    if (warningMs) {
      inactivityWarningTimer = setTimeout(() => {
        if (!valid()) return;
        inactivityWarning = { autoStopAt };
        mark("quiet.warned", { note: noteId });
        void draw();
      }, warningMs);
      inactivityWarningTimer.unref();
    }
    if (warned) void draw();
  };
  const publishLevels = (levels: MeetingAudioLevels | null) => {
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
    clearInactivityStop();
    pendingInactivityStop = undefined;
    resumingInactivityStop = undefined;
  };
  const stopLiveReads = () => {
    stopStatusWatch?.();
    stopStatusWatch = undefined;
    recheckRecordingPolicy = undefined;
    if (liveTimer) clearTimeout(liveTimer);
    liveTimer = undefined;
    liveAbort?.abort();
    liveAbort = undefined;
  };
  const clearLive = () => {
    transcriptionWarning = undefined;
    markedBlocked = false;
    stopLiveReads();
    legacyStopStatus = false;
    recordingPolicyAuthorized = false;
    liveWork = undefined;
    liveNote = undefined;
    widgetTranscript = undefined;
    markedSavedTranscript = false;
    markedInterim = false;
    markedLocal = false;
    recordingNote = undefined;
    recordingId = undefined;
    timingDeniedRecordingId = undefined;
    liveOffset = 0;
    publishLevels(null);
  };
  let captureStarting = false;
  let capturePhase: MeetingState = "ready";
  let revealNewRecordingNote = false;
  let recordingEpoch = 0;
  let screenLocked = false;
  let systemSleeping = false;
  let forcedQuit: { source: "update" | "system"; work: Promise<void> } | undefined;
  let startEpoch = 0;
  let sleepStop:
    | {
        run: Owner;
        version: number;
        finish?: Promise<void>;
        wake?: AbortController;
      }
    | undefined;
  let remoteStopEpoch: number | undefined;
  let deletedEpoch: number | undefined;
  let upcoming: MeetingItem[] = [];
  let enabling: Promise<void> | undefined;
  const operations = new Map<
    "start" | "replace" | "finish" | "new-note",
    { work: Promise<void>; request: StartRequest | undefined }
  >();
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
    return run;
  };
  const clearPendingNotice = (notice: DetectionNotice) => {
    if (pendingNotice !== notice) return false;
    pendingNotice = undefined;
    clearCallNoticeTimer();
    return true;
  };
  const hidePendingNotice = () => {
    if (pendingNotice && clearPendingNotice(pendingNotice)) surfaces?.hideNotice();
  };
  const offersSuppressed = () => screenLocked || systemSleeping || forcedQuit !== undefined;
  const cancelWakeRetry = () => {
    if (!sleepStop) return;
    sleepStop.wake?.abort();
    delete sleepStop.wake;
    clearFinishRetry();
  };
  const clearSleepStop = () => {
    cancelWakeRetry();
    sleepStop = undefined;
  };
  const markSuppressed = (notice: DetectionNotice, reason: string) =>
    mark("offer.suppressed", {
      reason,
      source: notice.event.source,
      platform: notice.event.platform,
    });
  const recheckViewedReminder = async () => {
    const notice = pendingNotice;
    const run = owner;
    if (
      !run ||
      !current(run) ||
      notice?.event.source !== "calendar" ||
      !options.viewedCalendarEvent
    )
      return;
    const eventId = calendarEventId(notice.event.meeting as Record<string, unknown>);
    if (
      eventId &&
      (await options.viewedCalendarEvent(run.session, run.identity)) === eventId &&
      current(run) &&
      clearPendingNotice(notice)
    ) {
      surfaces?.hideNotice();
      markSuppressed(notice, "viewed-event");
    }
  };
  const draw = () =>
    surfaces
      ?.update({
        upcoming,
        recording: recording && !captureClosed,
        starting: capturePhase === "starting",
        stopping: capturePhase === "stopping" && !pendingFinish && !captureClosed,
        pendingFinish,
        ...(recording &&
        recordingNote &&
        !offRecord &&
        !transcriptionWarning &&
        recordingSystemAudio &&
        options.speakerTagsPermissionNeeded?.() &&
        !dismissedSpeakerTags.has(recordingNote) &&
        !notificationPreferences.speakerTagsDismissedNotes?.includes(recordingNote)
          ? { speakerTagsPermissionNeeded: true }
          : {}),
        ...(liveNote ? { liveNote: widgetTranscript?.note(liveNote) ?? liveNote } : {}),
        ...(transcriptionWarning ? { transcriptionWarning } : {}),
        ...(inactivityWarning ? { inactivityWarning } : {}),
        ...(inactivityStop ? { inactivityStop: inactivityStop.notice } : {}),
        ...(offRecord?.ready ? { offRecord: offRecord.notice } : {}),
        ...(capturePhase === "recording" && recordingId && !offRecord && flow.holdOffRecord
          ? { offRecordRecordingId: recordingId }
          : {}),
      })
      .catch(report);
  const revoke = async () => {
    // Quit tears down the session after dispose began; revoking then would discard the recording.
    if (disposed) return;
    if (revoking) return revoking;
    options.log?.("meetings: revoking surfaces and recording");
    clearInactivityState();
    policyPrompt?.abort();
    clearOffRecord();
    clearCallEnd();
    clearFinishRetry();
    activeCalls.clear();
    dismissedSpeakerTags.clear();
    recordingCall = undefined;
    recordingJoinUrl = undefined;
    recordingEventId = undefined;
    recordingEventEnd = undefined;
    startingNote = undefined;
    epoch++;
    preferences = defaultMeetingPreferences();
    preferenceStore = undefined;
    preferenceOwner = undefined;
    initializingPreferences = undefined;
    calendarSnapshot = [];
    recordingEpoch++;
    clearSleepStop();
    captureNote = undefined;
    replacingCall = undefined;
    clearLive();
    if (calendarTimer) clearInterval(calendarTimer);
    calendarTimer = undefined;
    calendarAbort?.abort();
    calendarAbort = undefined;
    refreshing = undefined;
    operations.clear();
    captureOffer = undefined;
    captureStarting = false;
    capturePhase = "ready";
    revealNewRecordingNote = false;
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
  const authorize = async (run = owner, signal?: AbortSignal) => {
    try {
      if (!current(run)) throw new MeetingIdentityRevokedError();
      const identity = await readMeetingIdentity(run.session, origin, signal);
      signal?.throwIfAborted();
      if (!current(run) || identity !== run.identity) throw new MeetingIdentityRevokedError();
      return run;
    } catch (error) {
      if (!signal?.aborted && !disposed && owner === run && isConfirmedRevocation(error))
        await revoke();
      throw error;
    }
  };
  let liveWork: Promise<void> | undefined;
  const createWidgetTranscript = (
    session: ConstructorParameters<typeof MeetingWidgetTranscript>[0],
  ) =>
    new MeetingWidgetTranscript(
      session,
      options.inactivityTimeouts &&
        (() => {
          if (transcriptInactivityEnabled) armInactivity();
        }),
    );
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
  function requestRecordingStop(
    run: Owner,
    version: number,
    id: string | undefined,
    reason: RecordingStopReason,
    source: "note" | "server",
  ): boolean {
    if (
      !current(run) ||
      flowOwner !== run ||
      version !== recordingEpoch ||
      !recording ||
      recordingId !== id ||
      deletedEpoch === version
    )
      return false;
    if (reason === "document_deleted") {
      if (!id) return false;
      deletedEpoch = version;
      pendingInactivityStop = undefined;
      mark("stop.requested", { reason, note: recordingNote, recordingId: id });
      clearLive();
      void draw();
      void finish(run, version, id).catch(report);
    } else {
      if (capturePhase === "stopping" || remoteStopEpoch === version) return true;
      remoteStopEpoch = version;
      options.log?.(
        source === "note"
          ? "meetings: stop requested remotely on note; finishing capture"
          : "meetings: server reported recording_stopped; stopping capture",
      );
      mark("stop.requested", { reason: source, note: recordingNote, recordingId: id });
      void finish(run, version).catch(report);
    }
    return true;
  }
  async function presentPolicy(
    decision: TranscribingPolicyNotice,
    signal?: AbortSignal,
    retryInMs?: number,
  ) {
    policyPrompt?.abort();
    const prompt = new AbortController();
    const promptSignal = signal ? AbortSignal.any([prompt.signal, signal]) : prompt.signal;
    policyPrompt = prompt;
    let shouldRetry = false;
    const timer =
      retryInMs === undefined
        ? undefined
        : setTimeout(() => {
            if (prompt.signal.aborted || signal?.aborted) return;
            shouldRetry = true;
            prompt.abort();
          }, retryInMs);
    timer?.unref();
    try {
      const accepted = await surfaces?.showTranscribingPolicy?.(decision, promptSignal);
      return !signal?.aborted && (shouldRetry || (!promptSignal.aborted && accepted === true));
    } finally {
      if (timer) clearTimeout(timer);
      if (policyPrompt === prompt) policyPrompt = undefined;
    }
  }
  function policyContextCurrent(call: string | null | undefined) {
    const observedCall = call ? activeCalls.get(call) : undefined;
    const revision = calendarRevision;
    return () =>
      calendarRevision === revision &&
      (!call || (!!observedCall && activeCalls.get(call) === observedCall));
  }
  function retainPolicyCall(call: string | null | undefined, contextCurrent: () => boolean) {
    if (!call) return;
    policyCallCurrent = contextCurrent;
    return () => {
      if (policyCallCurrent !== contextCurrent) return;
      policyCallCurrent = undefined;
      syncCaptureDetection();
    };
  }
  async function stopForPolicy(
    run: Owner,
    version: number,
    noteId: string,
    id: string,
    decision: TranscribingPolicyNotice,
  ) {
    if (
      !current(run) ||
      flowOwner !== run ||
      recordingEpoch !== version ||
      recordingId !== id ||
      !recording ||
      capturePhase === "stopping" ||
      remoteStopEpoch === version
    )
      return;
    remoteStopEpoch = version;
    pendingInactivityStop = undefined;
    const intent = offRecord?.notice.kind === "prompt" ? "off_record_requested" : "calendar_policy";
    clearOffRecord();
    const call = recordingCall;
    const contextCurrent = policyContextCurrent(call);
    const meeting = { id: recordingEventId, joinUrl: recordingJoinUrl };
    mark("stop.requested", { reason: "calendar-policy", note: noteId, recordingId: id });
    const releaseCall = retainPolicyCall(call, contextCurrent);
    try {
      await finish(run, version, undefined, intent);
      const ready = () =>
        recordingEpoch === version + 1 && !recording && !operations.has("replace");
      await offerPolicyResume(run, noteId, meeting, call, decision, ready, contextCurrent);
    } finally {
      releaseCall?.();
    }
  }
  async function offerPolicyResume(
    run: Owner,
    noteId: string,
    meeting: Record<string, unknown> | undefined,
    call: string | null | undefined,
    decision: TranscribingPolicyNotice,
    ready: () => boolean,
    contextCurrent: () => boolean,
  ) {
    const isCurrent = () => current(run) && !offersSuppressed() && contextCurrent();
    if (!isCurrent() || !ready()) return;
    const accepted = await presentPolicy(
      decision,
      undefined,
      decision.outcome === "unavailable" ? 5000 : undefined,
    );
    if (!accepted || !isCurrent() || !ready() || isCaptureBusy() || decision.outcome === "block")
      return;
    await startRecordingNote(noteId, meeting, isCurrent, false, undefined, call, true, decision);
  }
  function watchRecordingStatus(run: Owner, noteId: string, id: string, policyAuthorized: boolean) {
    const version = recordingEpoch;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    let polling = false;
    let revision = 0;
    let evaluated = 0;
    let nextRefresh = 0;
    let nextBoundary = Infinity;
    let policyCheck: "evaluate" | "refresh" | undefined;
    stopStatusWatch = () => {
      controller.abort();
      if (timer) clearTimeout(timer);
    };
    const valid = () =>
      !controller.signal.aborted &&
      current(run) &&
      version === recordingEpoch &&
      recordingId === id;
    const poll = async () => {
      if (polling || !valid() || legacyStopStatus) return;
      if (timer) clearTimeout(timer);
      polling = true;
      const now = Date.now();
      const readingRevision = revision;
      if (policyAuthorized) {
        if (now >= nextRefresh) {
          policyCheck = "refresh";
          nextRefresh = now + 600_000 + Math.floor(Math.random() * 5000);
        }
        if (now >= nextBoundary || revision !== evaluated) policyCheck ??= "evaluate";
        if (policyCheck) evaluated = readingRevision;
        if (now >= nextBoundary) nextBoundary = Infinity;
      }
      try {
        const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(15_000)]);
        const status = await readMeetingRecordingStatus({
          origin: options.origin,
          noteId,
          recordingId: id,
          session: run.session,
          signal,
          evaluatePolicy: policyCheck !== undefined,
          refreshCalendar: policyCheck === "refresh",
        });
        if (!valid()) return;
        if (status === "legacy") {
          legacyStopStatus = true;
          return;
        }
        let reason: RecordingStopReason | undefined;
        if (typeof status === "object") {
          if (revision === readingRevision) {
            const boundary = status.nextBoundaryAtUnixMs;
            if (policyCheck || boundary !== undefined)
              nextBoundary =
                boundary !== undefined && boundary + 100 > now ? boundary + 100 : Infinity;
            policyCheck = undefined;
            if (status.policy !== "allow") {
              void stopForPolicy(run, version, noteId, id, status.policy).catch(report);
              return;
            }
          }
          if (status.stopRequested) reason = "recording_stopped";
        } else reason = status;
        if (!reason) return;
        await authorize(run);
        if (valid()) requestRecordingStop(run, version, id, reason, "note");
      } catch {
      } finally {
        polling = false;
        if (valid() && !legacyStopStatus) {
          const time = Date.now();
          const due = policyAuthorized
            ? Math.min(nextRefresh, nextBoundary, revision !== evaluated ? time : Infinity)
            : Infinity;
          timer = setTimeout(() => void poll(), Math.min(5000, Math.max(0, due - time)));
          timer.unref();
        }
      }
    };
    if (policyAuthorized)
      recheckRecordingPolicy = () => {
        if (!valid()) return;
        revision++;
        void poll();
      };
    void poll();
  }
  async function readLiveNote() {
    if (
      liveAbort ||
      !recording ||
      capturePhase === "stopping" ||
      !recordingNote ||
      !flowOwner ||
      !current(flowOwner)
    )
      return;
    if (liveTimer) clearTimeout(liveTimer);
    liveTimer = undefined;
    const run = flowOwner,
      noteId = recordingNote,
      clientRecordingId = recordingId,
      version = recordingEpoch;
    const abort = new AbortController();
    liveAbort = abort;
    const signal = AbortSignal.any([abort.signal, AbortSignal.timeout(15000)]);
    let transcriptCandidate: (LiveMeetingNote & { offset: number }) | undefined;
    const valid = () =>
      current(run) &&
      recording &&
      capturePhase !== "stopping" &&
      recordingNote === noteId &&
      recordingId === clientRecordingId &&
      version === recordingEpoch &&
      !abort.signal.aborted;
    const publish = async (next: LiveMeetingNote & { offset: number }) => {
      if (!widgetTranscript && clientRecordingId)
        widgetTranscript = createWidgetTranscript({ documentId: noteId, clientRecordingId });
      const changed = JSON.stringify(liveNote) !== JSON.stringify(next);
      const replaced = widgetTranscript?.acceptSaved(next);
      if (!markedSavedTranscript && next.segments.length) {
        markedSavedTranscript = true;
        mark("transcript.first", { note: noteId });
      }
      liveNote = next;
      liveOffset = next.offset;
      if (changed || replaced) await draw();
    };
    try {
      await authorize(run);
      if (!valid()) return;
      const next = await readLiveMeetingNote({
        origin: options.origin,
        noteId,
        session: run.session,
        offset: liveOffset,
        ...(clientRecordingId ? { recordingId: clientRecordingId } : {}),
        skipTiming: timingDeniedRecordingId === clientRecordingId,
        onStopRequested: async (reason) => {
          if (!legacyStopStatus) return false;
          await authorize(run);
          return valid() && requestRecordingStop(run, version, clientRecordingId, reason, "note");
        },
        onTranscriptReady: (candidate) => {
          transcriptCandidate = candidate;
        },
        signal,
      });
      if (!next) return;
      await authorize(run);
      if (valid()) await publish(next);
    } catch (error) {
      if (!valid()) return;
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
        if (!valid()) return;
        if (error instanceof RecordingTimingAccessDeniedError)
          timingDeniedRecordingId = clientRecordingId;
        await publish({
          ...transcriptCandidate,
          recordingTiming: {
            clientRecordingId,
            captureStartedAtUnixMs: null,
            firstSystemStartMs: null,
            firstSystemTranscriptAtUnixMs: null,
            basis: "unknown",
          },
        });
      } else {
        if (error instanceof LiveMeetingNoteAccessLostError) {
          liveNote = undefined;
          liveOffset = 0;
          widgetTranscript = undefined;
        }
        liveNote = {
          ...(liveNote ?? { title: "Meeting Notes", segments: [] }),
          phase: "unavailable",
        };
        await draw();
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
    captureSources: () => {
      const { systemAudio } = preferences;
      if (captureStarting) recordingSystemAudio = systemAudio;
      return { systemAudio };
    },
    microphoneTarget: () => {
      const event = recordingCall ? activeCalls.get(recordingCall)?.event : undefined;
      if (event?.source === "native" && typeof event.bundleId === "string") {
        return { bundleId: event.bundleId };
      }
      if (
        event?.source === "browser" &&
        joinLink(event.joinUrl) &&
        typeof event.browserBundleId === "string" &&
        typeof event.browserPid === "number" &&
        Number.isSafeInteger(event.browserPid) &&
        event.browserPid > 0
      ) {
        return { bundleId: event.browserBundleId, pid: event.browserPid };
      }
    },
    speakerTarget: () =>
      speakerTarget(
        recordingCall ? activeCalls.get(recordingCall)?.event : undefined,
        !!recordingJoinUrl && captureOffer?.event.source !== "native",
      ),
    transcriptionLanguage: () => preferences.transcriptionLanguage,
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
        capturePhase !== "stopping" &&
        recordingNote === session.documentId &&
        recordingId === session.clientRecordingId
      )
        publishLevels(null);
    },
    onSilence(id) {
      if (
        !flowOwner ||
        !current(flowOwner) ||
        !canTrackInactivity() ||
        transcriptInactivityEnabled ||
        recordingId !== id
      )
        return;
      options.log?.(
        "meetings: stopping after five minutes of observed silence on both audio sources",
      );
      mark("stop.requested", { reason: "silence", note: recordingNote });
      void finish(flowOwner, recordingEpoch).catch(report);
    },
    onCaptureClosed() {
      if (!flowOwner || !current(flowOwner) || capturePhase !== "stopping") return;
      options.log?.("meetings: audio capture closed; finishing the note in the background");
      captureClosed = true;
      void draw();
    },
    onRemoteSilence(id) {
      const run = flowOwner;
      const noteId = recordingNote;
      const liveCall = typeof recordingCall === "string" && activeCalls.has(recordingCall);
      const virtual = typeof recordingCall === "string" || recordingJoinUrl !== undefined;
      const scheduled = recordingEventEnd !== undefined && Date.now() < recordingEventEnd;
      if (
        !run ||
        !noteId ||
        !current(run) ||
        !canTrackInactivity() ||
        recordingId !== id ||
        operations.has("finish") ||
        !virtual ||
        liveCall ||
        scheduled
      )
        return;
      // Detection lost the call (or never saw it) and its slot is over: fail closed with Resume.
      options.log?.(
        "meetings: stopping because the call is no longer detected and the other side has been silent for three minutes",
      );
      mark("stop.requested", { reason: "no-remote-audio", note: noteId });
      pendingInactivityStop = {
        notice: { id: String(recordingEpoch), minutes: Math.round(REMOTE_SILENCE_MS / 60_000) },
        noteId,
        owner: run,
        detection: undefined,
      };
      void finish(run, recordingEpoch).catch(report);
    },
    onRemoteStop(id, reason) {
      if (flowOwner) requestRecordingStop(flowOwner, recordingEpoch, id, reason, "server");
    },
    presentTranscribingPolicy(_noteId, decision, signal, retryInMs) {
      return presentPolicy(decision, signal, retryInMs);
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
        : isPermanentChunkConflict(error)
          ? "Transcription stopped"
          : reason === "transcription_not_configured"
            ? "Transcription paused — reconnect Builder.io in Settings. Audio is kept."
            : "We're having trouble transcribing your meeting.";
      if (transcriptionWarning === next) return;
      transcriptionWarning = next;
      void draw();
    },
    onAudioLevels(levels) {
      if (
        !flowOwner ||
        !current(flowOwner) ||
        !recording ||
        capturePhase === "stopping" ||
        recordingNote !== levels.documentId ||
        recordingId !== levels.clientRecordingId
      )
        return;
      publishLevels(levels);
    },
    onRecordingNote(id) {
      if (!flowOwner || !current(flowOwner)) return;
      clearLive();
      recordingNote = captureNote = id;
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
      recordingPolicyAuthorized = session.policyAuthorized === true;
      widgetTranscript = createWidgetTranscript(session);
    },
    onRevoked() {
      if (flowOwner && owner === flowOwner) void revoke().catch(report);
    },
    onRecoveryNeeded(failure) {
      if (flowOwner && current(flowOwner)) {
        if (failure)
          mark("capture.recovery-needed", {
            recordingId: failure.recordingId,
            reason: failure.reason,
            ...(failure.reason === "audio_stalled" && failure.source
              ? { source: failure.source }
              : {}),
          });
        pendingFinish = true;
        recording = false;
        if (offRecord?.notice.kind === "prompt") clearOffRecord();
        clearCallEnd();
        clearInactivity();
        clearLive();
        void draw();
      }
    },
    onNoteCreated: (id) => {
      if (flowOwner && current(flowOwner)) options.openNote(id, { reveal: revealNewRecordingNote });
    },
    onState(state, message) {
      if (!flowOwner || !current(flowOwner)) return;
      capturePhase = state;
      recording = state === "recording" || state === "stopping";
      mark(`recording.${state}`, { note: recordingNote });
      const hadLiveNote = recordingNote !== undefined;
      const stoppedNote = recordingNote ?? captureNote;
      if (state !== "stopping") captureClosed = false;
      else if (stoppedNote) stoppedNotes.add(stoppedNote);
      if (state === "recording") {
        clearOffRecord();
        clearInactivityStop();
        armInactivity();
      }
      if (state === "stopping") {
        if (offRecord?.notice.kind === "prompt") clearOffRecord();
        clearCallEnd();
        clearInactivity();
        stopLiveReads();
        publishLevels(null);
      }
      if (state === "ready" || state === "disabled" || state === "error") {
        if (offRecord?.notice.kind === "prompt" || message === "document_deleted") clearOffRecord();
        if (message === "document_deleted") pendingInactivityStop = undefined;
        clearCallEnd();
        clearInactivity();
        recordingCall = undefined;
        recordingJoinUrl = undefined;
        recordingEventId = undefined;
        recordingEventEnd = undefined;
        clearLive();
        if (
          state !== "error" ||
          sleepStop?.run !== flowOwner ||
          sleepStop.version !== recordingEpoch
        ) {
          recordingEpoch++;
          clearSleepStop();
        }
        if (state !== "error") {
          clearFinishRetry();
          captureNote = undefined;
          pendingFinish = false;
        }
        if (!captureStarting) syncCaptureDetection();
      }
      // The original keeps the nub up when transcription errors, swapping the capture indicator for a
      // spinner and adding the pill's `!` badge (nub 6959-6972, 6025-6033, 8345-8346); hiding it here
      // is the "widget disappeared mid-call" report. clearLive() drops the note, so this is decided from
      // the note that was live when the error arrived.
      transcriptionWarning = state === "error" && hadLiveNote ? "Transcription stopped" : undefined;
      options.onState?.(
        state,
        message === "document_deleted" || message === "off_record_requested" ? message : undefined,
      );
      if (state === "recording") {
        if (!stopStatusWatch && recordingNote && recordingId)
          watchRecordingStatus(flowOwner, recordingNote, recordingId, recordingPolicyAuthorized);
        void refreshLiveNote().catch(report);
      }
      void draw();
    },
  });
  const activeCallFor = (joinUrl: string | undefined) => {
    if (!joinUrl) {
      if (activeCalls.size !== 1) return;
      const entry = activeCalls.entries().next().value;
      if (entry && (entry[1].event.source === "native" || joinLink(entry[1].event.joinUrl)))
        return entry[0];
      return;
    }
    const matches = [...activeCalls].filter(([, { event }]) => callMatchesJoin(event, joinUrl));
    const browserMatches = matches.filter(
      ([, { event }]) => event.source === "browser" && joinLink(event.joinUrl),
    );
    const candidates = browserMatches.length ? browserMatches : matches;
    if (candidates.length === 1) return candidates[0]?.[0];
  };
  const trackCall = (notice: DetectionNotice) => {
    const { event } = notice;
    const key = sourceKey(event);
    if (!key) return;
    if (!activeCalls.has(key)) mark("call.detected", { call: key });
    activeCalls.set(key, notice);
    const pause = offRecord;
    if (
      pause?.callEnd &&
      matchesCall(event, key, pause.call, pause.joinUrl) &&
      (event.type === "rejoined" || event.episodeId === undefined)
    ) {
      clearTimeout(pause.callEnd);
      delete pause.callEnd;
    }
    if (!recording && !captureStarting) return;
    if (event.type === "rejoined") {
      if (recordingCall === key) clearCallEnd();
      return;
    }
    if (
      recordingCall === undefined &&
      callEndTimer === undefined &&
      expiredCallEpoch !== recordingEpoch &&
      (recordingJoinUrl || event.source === "native") &&
      activeCallFor(recordingJoinUrl) === key
    ) {
      recordingCall = key;
      if (pause?.notice.kind === "prompt") pause.call = key;
      if (replacingCall?.version === recordingEpoch) replacingCall.key = key;
    }
    if (recordingCall === key && event.episodeId === undefined) clearCallEnd();
  };
  const detection = createMeetingDetection({
    session: options.session,
    identity: (session) => readMeetingIdentity(session, origin),
    permissionGranted: options.detectionPermissionGranted ?? options.permissionGranted,
    notificationLeadSeconds: () => preferences.notificationLeadSeconds,
    onError: report,
    createHelper:
      options.createDetectionHelper ??
      (() => createDetectionHelper(options.executable, options.stateDir)),
    isRecordingKey(key, event) {
      return (
        ((recording || captureStarting) &&
          matchesCall(event, key, recordingCall, recordingJoinUrl)) ||
        (!!offRecord && matchesCall(event, key, offRecord.call, offRecord.joinUrl)) ||
        (!!replacingCall && matchesCall(event, key, replacingCall.key, replacingCall.joinUrl))
      );
    },
    onCallUpdate(notice) {
      if (current()) trackCall(notice);
    },
    onNotice(notice) {
      if (!current()) return;
      const callNotice = notice.event.source !== "calendar";
      if (callNotice) {
        trackCall(notice);
        localSpeech?.warm(preferences.systemAudio ? 2 : 1, preferences.transcriptionLanguage);
      }
      const configuredCooldown = options.callNoticeCooldownMs;
      const cooldown =
        configuredCooldown !== undefined &&
        Number.isFinite(configuredCooldown) &&
        configuredCooldown >= 0
          ? configuredCooldown
          : 120_000;
      const scheduled = callNotice ? undefined : (notice.event.meeting as Record<string, unknown>);
      const scheduledId = calendarEventId(scheduled);
      const suppressionReason = (recordedNoteEvent?: string) => {
        if (offersSuppressed()) return "system-away";
        const pause = offRecord;
        if (
          pause?.notice.kind === "paused" &&
          (callNotice
            ? matchesCall(notice.event, sourceKey(notice.event), pause.call, pause.joinUrl)
            : scheduledId && scheduledId === pause.eventId)
        )
          return "recording";
        if (
          (recording || captureStarting) &&
          (callNotice || (scheduledId && scheduledId === (recordingEventId ?? recordedNoteEvent)))
        )
          return "recording";
        if (pendingFinish) return "finishing";
        if (inactivityWarning) return "inactivity-notice";
        const blocked = noticeBlocked(notice.event);
        if (blocked) return blocked;
        if (scheduled && (!freshCalendarReminder(scheduled) || calendarReminderExpired(notice)))
          return "stale-event";
        if (
          callNotice &&
          lastCallNoticeAt !== undefined &&
          Date.now() - lastCallNoticeAt < cooldown
        )
          return "cooldown";
      };
      const suppressed = (recordedNoteEvent?: string) => {
        const reason = suppressionReason(recordedNoteEvent);
        if (reason) markSuppressed(notice, reason);
        return reason !== undefined;
      };
      if (suppressed()) return;
      clearCallNoticeTimer();
      if (pendingNotice && pendingNotice !== notice) surfaces?.hideNotice();
      pendingNotice = notice;
      offerVersion++;
      const present = async () => {
        const presentationOwner = owner;
        if (!current(presentationOwner) || pendingNotice !== notice) return;
        if (suppressed()) {
          clearPendingNotice(notice);
          return;
        }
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
        const meeting = (notice.event.meeting ?? nearby) as Record<string, unknown> | undefined;
        const eventId = calendarEventId(meeting);
        if (eventId) {
          const activeNote =
            recording || captureStarting ? (recordingNote ?? startingNote) : undefined;
          const recordedNoteEvent =
            !callNotice && activeNote && !recordingEventId && options.calendarEventForNote
              ? await options.calendarEventForNote(
                  activeNote,
                  presentationOwner.session,
                  presentationOwner.identity,
                )
              : undefined;
          const viewedEvent = options.viewedCalendarEvent
            ? await options.viewedCalendarEvent(
                presentationOwner.session,
                presentationOwner.identity,
              )
            : undefined;
          if (!current(presentationOwner) || pendingNotice !== notice) return;
          await notice.authorize();
          if (!current(presentationOwner) || pendingNotice !== notice) return;
          if (nearby && !currentCalendarMeeting(nearby)) {
            clearPendingNotice(notice);
            return;
          }
          if (
            suppressed(
              activeNote === (recordingNote ?? startingNote) ? recordedNoteEvent : undefined,
            )
          ) {
            clearPendingNotice(notice);
            return;
          }
          if (viewedEvent === eventId) {
            clearPendingNotice(notice);
            markSuppressed(notice, "viewed-event");
            return;
          }
        }
        if (callNotice && meeting) callMeetings.set(notice, { ...meeting });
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
        const joinUrl = meeting?.joinUrl ?? meeting?.join_url;
        const start = meeting?.scheduledStart ?? meeting?.scheduled_start;
        const end = meeting?.scheduledEnd ?? meeting?.scheduled_end;
        const startsAt = typeof start === "string" ? Date.parse(start) : undefined;
        if (!surfaces) return;
        await surfaces.showAskToRecord({
          title,
          phase: startsAt !== undefined && startsAt > Date.now() ? "upcoming" : "started",
          startsAt,
          body: noticeTimeRange(start, end, options.locale) ?? appName,
          calendar: notice.event.source === "calendar",
          callTitle: typeof meeting?.title === "string" ? meeting.title.trim() : "",
          joinApp: joinAppName(joinUrl),
          joinUrl: joinLink(joinUrl),
          detectedApp:
            detectedApp ??
            (typeof notice.event.browserBundleId === "string"
              ? notice.event.browserBundleId
              : typeof notice.event.appId === "string"
                ? notice.event.appId
                : undefined),
          notice,
          autoStart: autoStartAllowed(notice),
        });
        if (!current(presentationOwner) || pendingNotice !== notice) return;
        mark("offer.shown", { source: notice.event.source, platform });
        if (callNotice) lastCallNoticeAt = Date.now();
      };
      const configured = options.callNoticeDelayMs;
      const delay =
        configured !== undefined &&
        Number.isFinite(configured) &&
        configured >= 0 &&
        configured <= 2_147_483_647
          ? configured
          : 2000;
      const presentationFailed = (error: unknown) => {
        if (clearPendingNotice(notice)) {
          surfaces?.hideNotice();
          report(error);
        }
      };
      if (!callNotice || delay === 0) void present().catch(presentationFailed);
      else {
        const run = owner;
        callNoticeTimer = setTimeout(() => {
          callNoticeTimer = undefined;
          void notice
            .authorize()
            .then(() => {
              if (current(run)) return present();
            })
            .catch(presentationFailed);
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
      const matchesRecording = matchesCall(notice.event, key, recordingCall, recordingJoinUrl);
      const pause = offRecord;
      if (pause && matchesCall(notice.event, key, pause.call, pause.joinUrl) && !pause.callEnd) {
        pause.callEnd = setTimeout(() => {
          if (offRecord !== pause || pause.notice.kind !== "paused") return;
          clearOffRecord();
          syncCaptureDetection();
          void draw();
        }, CALL_END_GRACE_MS);
        pause.callEnd.unref();
      }
      if (replacingCall && matchesCall(notice.event, key, replacingCall.key, replacingCall.joinUrl))
        replacingCall.ended = true;
      if (
        !matchesRecording ||
        (!recording && !captureStarting) ||
        callEndTimer !== undefined ||
        expiredCallEpoch === recordingEpoch
      )
        return;
      const run = owner;
      const version = recordingEpoch;
      const expectedCall = recordingCall;
      const expectedJoinUrl = recordingJoinUrl;
      callEndTimer = setTimeout(() => {
        callEndTimer = undefined;
        if (
          !current(run) ||
          recordingEpoch !== version ||
          recordingCall !== expectedCall ||
          recordingJoinUrl !== expectedJoinUrl
        )
          return;
        expiredCallEpoch = version;
        options.log?.("meetings: the recorded call ended; stopping after the grace period");
        mark("stop.requested", { reason: "call-ended", note: recordingNote });
        if (captureStarting && !recording) void flow.interruptStartup?.().catch(report);
        const note = recordingNote ?? startingNote;
        void finish(run, version)
          .then(() => {
            if (!note || !current(run) || recording || captureStarting || forcedQuit) return;
            return surfaces?.showCallEnded?.(() => {
              void authorize(run)
                .then(() => {
                  assertCurrent(run);
                  options.openNote(note);
                })
                .catch(report);
            });
          })
          .catch(report);
      }, CALL_END_GRACE_MS);
      callEndTimer.unref();
    },
    onAbstain(event) {
      const key = sourceKey(event);
      if (key) activeCalls.delete(key);
      if (pendingNotice && sourceKey(pendingNotice.event) === key) {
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
  const syncDetection = async () => {
    if (!current()) return;
    const pausedCall =
      offRecord?.notice.kind === "paused" &&
      (typeof offRecord.call === "string" ||
        (offRecord.call === undefined && offRecord.joinUrl !== undefined));
    if (
      noticesEnabled() ||
      recording ||
      captureStarting ||
      replacingCall ||
      pausedCall ||
      policyCallCurrent?.()
    ) {
      if (!detection.owner()) await enableDetection();
    } else if (detection.owner()) {
      pausingDetection = true;
      try {
        await detection.disable();
      } finally {
        pausingDetection = false;
      }
    }
  };
  function syncCaptureDetection() {
    if (!noticesEnabled()) void settingsTransaction(syncDetection).catch(report);
  }
  const canReplaceRecording = (offer?: DetectionNotice) => {
    if (offer?.event.source !== "calendar" || pendingNotice !== offer) return false;
    const id = calendarEventId(meetingFor(offer));
    return id !== undefined && id !== recordingEventId;
  };
  const captureOperationBusy = () =>
    captureStarting ||
    pendingFinish ||
    operations.has("start") ||
    operations.has("replace") ||
    operations.has("finish");
  const captureBusy = (offer?: DetectionNotice) =>
    captureOperationBusy() || (recording && !canReplaceRecording(offer));
  const isCaptureBusy = () => recording || captureOperationBusy();
  const single = (
    kind: "start" | "replace" | "finish" | "new-note",
    action: () => Promise<void>,
    request?: StartRequest,
  ): Promise<void> => {
    const same = operations.get(kind);
    if (same && (!request || request.every((value, index) => value === same.request?.[index])))
      return same.work;
    const starting = operations.get("start") ?? operations.get("replace");
    if (kind === "finish") {
      const captureStartup = operations.get("start") ?? (captureStarting ? starting : undefined);
      if (captureStartup) return captureStartup.work.then(() => single(kind, action));
    }
    if ((kind === "start" || kind === "replace") && (starting || operations.has("finish")))
      return Promise.reject(new Error("A meeting capture operation is already in progress"));
    const work = action();
    const operation = { work, request };
    operations.set(kind, operation);
    if (kind !== "new-note") surfaces?.refreshOfferStart?.();
    void work
      .finally(() => {
        if (operations.get(kind) !== operation) return;
        operations.delete(kind);
        if (kind !== "new-note") surfaces?.refreshOfferStart?.();
      })
      .catch(() => {});
    return work;
  };
  const autoStartAllowed = (offer: DetectionNotice) => {
    const key = sourceKey(offer.event);
    return (
      !offersSuppressed() &&
      offer.event.source !== "calendar" &&
      key !== undefined &&
      activeCalls.get(key) === offer &&
      notificationPreferences.autoStartDetectedMeetings &&
      noticeAllowed(offer.event) &&
      options.canAutoStartCapture?.({ systemAudio: preferences.systemAudio }) === true
    );
  };
  const scheduleFinishRetry = (delay: number, retry: () => void) => {
    clearFinishRetry();
    if (systemSleeping || forcedQuit) return;
    finishRetryTimer = setTimeout(() => {
      finishRetryTimer = undefined;
      retry();
    }, delay);
    finishRetryTimer.unref();
  };
  const finishCapture = async (
    run: Owner,
    version?: number,
    deletedRecordingId?: string,
    intent?: RecordingFinishIntent,
  ) => {
    assertCurrent(run);
    if (version !== undefined && recordingEpoch !== version) return;
    clearFinishRetry();
    clearCallEnd();
    clearInactivity();
    const outcome = pendingInactivityStop;
    const offer = captureOffer;
    try {
      if (deletedRecordingId) await flow.discardRecording(deletedRecordingId);
      else await flow.stop(intent);
      if (!current(run) || flowOwner !== run || forcedQuit) return;
      pendingFinish = false;
      if (offer) surfaces?.hideNotice(false, offer);
      captureOffer = undefined;
      if (offRecord?.notice.kind === "paused" && !offRecord.ready) {
        offRecord.ready = true;
        await draw();
      }
      if (outcome && pendingInactivityStop === outcome) {
        pendingInactivityStop = undefined;
        clearInactivityStop();
        inactivityStop = outcome;
        inactivityExpiry = setTimeout(() => {
          if (inactivityStop !== outcome) return;
          clearInactivityStop();
          void draw();
        }, 30 * 60_000);
        inactivityExpiry.unref();
        await draw();
      }
    } catch (error) {
      if (flowOwner !== run || forcedQuit) throw error;
      if (current(run) && isConfirmedRevocation(error)) {
        await revoke();
        throw error;
      }
      if (current(run)) {
        recording = false;
        pendingFinish = !isPermanentChunkConflict(error);
        if (!pendingFinish && offRecord?.notice.kind === "paused") {
          clearOffRecord();
          syncCaptureDetection();
        }
        if (isMeetingSyncRetryable(error) && !sleepStop) {
          const retryEpoch = recordingEpoch;
          scheduleFinishRetry(TRANSCRIPT_SYNC_RETRY_MS, () => {
            if (current(run) && pendingFinish && recordingEpoch === retryEpoch)
              void finish(run, retryEpoch).catch(() => {});
          });
        }
        options.onState?.("error");
        void draw();
      }
      throw error;
    }
  };
  const finish = (
    expected = owner,
    version = operations.has("replace") ? recordingEpoch : undefined,
    deletedRecordingId?: string,
    intent: RecordingFinishIntent | undefined = offRecord?.notice.kind === "prompt" &&
    offRecord.owner === expected
      ? "off_record_requested"
      : undefined,
  ) => {
    if (deletedRecordingId && operations.has("finish"))
      return flow.discardRecording(deletedRecordingId);
    return single("finish", () =>
      finishCapture(assertCurrent(expected), version, deletedRecordingId, intent),
    );
  };
  const stopOffRecordPrompt = (): RecordingFinishIntent | undefined => {
    if (offRecord?.notice.kind !== "prompt") return;
    clearOffRecord();
    return "off_record_requested";
  };
  const systemWillSleep = () => {
    if (!systemSleeping) startEpoch++;
    systemSleeping = true;
    policyPrompt?.abort();
    const intent = stopOffRecordPrompt();
    const warned = inactivityWarning !== null;
    clearInactivity();
    clearCallEnd();
    cancelWakeRetry();
    hidePendingNotice();
    if (warned || intent) void draw();
    const run = flowOwner;
    if (sleepStop?.run === run && sleepStop?.version === recordingEpoch)
      return sleepStop.finish ?? Promise.resolve();
    if (!current(run) || forcedQuit) return Promise.resolve();
    const version = recordingEpoch;
    if (!recording) {
      if (pendingFinish && finishRetryTimer) {
        clearFinishRetry();
        sleepStop = { run, version };
      }
      return Promise.resolve();
    }
    mark("stop.requested", { reason: "sleep", note: recordingNote });
    const work = Promise.resolve().then(() => finish(run, version, undefined, intent));
    sleepStop = { run, version, finish: work };
    return work;
  };
  const systemDidWake = () => {
    systemSleeping = false;
    recheckRecordingPolicy?.();
    const stop = sleepStop;
    if (!stop || stop.wake) return;
    if (!current(stop.run)) {
      clearSleepStop();
      return;
    }
    const wake = new AbortController();
    stop.wake = wake;
    let failures = 0;
    const isCurrent = () =>
      sleepStop === stop &&
      !wake.signal.aborted &&
      current(stop.run) &&
      recordingEpoch === stop.version;
    const failed = (error: unknown) => {
      if (error instanceof ChunkUploadError && !error.retryable) {
        clearSleepStop();
        report(error);
        return true;
      }
      return false;
    };
    const retry = async () => {
      if (!isCurrent()) return;
      let connected = false;
      try {
        await authorize(stop.run, AbortSignal.any([wake.signal, AbortSignal.timeout(3_000)]));
        if (!isCurrent()) return;
        connected = true;
        await finish(stop.run, stop.version);
        if (isCurrent()) clearSleepStop();
      } catch (error) {
        if (!isCurrent() || failed(error)) return;
        if (!connected && ++failures === 100) {
          clearSleepStop();
          report(error);
          return;
        }
        scheduleFinishRetry(
          connected ? TRANSCRIPT_SYNC_RETRY_MS : uploadRetryDelayMs(failures),
          () => void retry(),
        );
      }
    };
    if (!stop.finish) {
      void retry();
      return;
    }
    void stop.finish.then(
      () => {
        if (sleepStop === stop) clearSleepStop();
      },
      (error: unknown) => {
        if (isCurrent() && !failed(error)) void retry();
      },
    );
  };
  const alwaysCurrent = () => true;
  const startCapture = (
    request: StartRequest,
    target: {
      replace: boolean;
      note?: string;
      startupCurrent?: () => boolean;
      automatic?: boolean;
      prepare(run: Owner, isCurrent: () => boolean, replacing: boolean): Promise<void>;
      begin(run: Owner, isCurrent: () => boolean, replacing: boolean): Promise<void>;
      onFailure?(isCurrent: () => boolean): Promise<void>;
    },
  ) =>
    single(
      target.replace ? "replace" : "start",
      async () => {
        const expected = request[0];
        const version = startEpoch;
        const targetCurrent = () => {
          try {
            return target.startupCurrent?.() ?? true;
          } catch {
            return false;
          }
        };
        const canStart = () =>
          !forcedQuit && !systemSleeping && version === startEpoch && targetCurrent();
        if (!canStart()) throw new Error("Meeting session changed");
        if (pendingFinish) throw new Error("Retry finishing the previous recording first");
        if (recording && !target.replace) throw new Error("A meeting is already recording");
        const original = recording
          ? {
              version: recordingEpoch,
              key: recordingCall,
              joinUrl: recordingJoinUrl,
              ended: callEndTimer !== undefined,
            }
          : undefined;
        replacingCall = original;
        policyPrompt?.abort();
        const isCurrent = () => canStart() && current(expected) && !original?.ended;
        const check = () => {
          assertCurrent(expected);
          if (!canStart()) throw new Error("Meeting session changed");
          if (pendingFinish) throw new Error("Retry finishing the previous recording first");
          if (original?.ended) throw new Error("The recorded call ended");
        };
        try {
          const run = await authorize(expected);
          if (original && recording && target.note && target.note === captureNote) {
            if (!canStart() || flowOwner !== run) throw new MeetingIdentityRevokedError();
            return;
          }
          check();
          const sources = { systemAudio: preferences.systemAudio };
          const permitted = target.automatic
            ? options.canAutoStartCapture?.(sources)
            : await options.permissionGranted(sources, isCurrent);
          check();
          if (!permitted) throw new Error("Meeting capture permission required");
          await authorize(run);
          check();
          await target.prepare(run, isCurrent, !!original);
          check();
          if (original) {
            const finishing = operations.get("finish");
            if (finishing) await finishing.work;
            else if (recording) {
              mark("stop.requested", { reason: "replacement", note: recordingNote });
              await finish(run, original.version);
            }
            await authorize(run);
            check();
          }
          await target.begin(run, isCurrent, !!original);
        } catch (error) {
          if (error instanceof TranscribingPolicyRefused) return;
          await target.onFailure?.(isCurrent).catch(report);
          throw error;
        } finally {
          if (original && replacingCall === original) {
            replacingCall = undefined;
            syncCaptureDetection();
          }
        }
      },
      request,
    );
  const beginCapture = async (
    run: Owner,
    target: {
      meeting?: Record<string, unknown> | undefined;
      notice?: DetectionNotice | undefined;
      call?: string | null | undefined;
      note?: string;
      reveal?: boolean;
      startupCurrent: () => boolean;
    },
    begin: (isCallCurrent: () => boolean) => Promise<void>,
  ) => {
    const { meeting, notice, note, reveal, call } = target;
    recordingSystemAudio = preferences.systemAudio;
    recordingEpoch++;
    const version = recordingEpoch;
    clearSleepStop();
    recordingEventId = calendarEventId(meeting);
    const scheduledEnd = meeting?.scheduledEnd ?? meeting?.scheduled_end;
    recordingEventEnd = typeof scheduledEnd === "string" ? Date.parse(scheduledEnd) : undefined;
    recordingJoinUrl = joinLink(meeting?.joinUrl ?? meeting?.join_url);
    recordingCall =
      call !== undefined
        ? call
        : notice && notice.event.source !== "calendar"
          ? sourceKey(notice.event)
          : activeCallFor(recordingJoinUrl);
    if (notice) {
      clearPendingNotice(notice);
      surfaces?.hideNotice(true, notice);
    } else if (note) {
      if (pendingNotice) clearPendingNotice(pendingNotice);
      surfaces?.hideNotice();
    } else if (!pendingNotice) {
      surfaces?.hideNotice(true);
    }
    captureOffer = notice;
    startingNote = note;
    captureStarting = true;
    revealNewRecordingNote = reveal ?? false;
    flowOwner = run;
    syncCaptureDetection();
    const captureCall = recordingCall;
    const captureContextCurrent = policyContextCurrent(captureCall);
    const contextCurrent = () => target.startupCurrent() && captureContextCurrent();
    try {
      await begin(() => expiredCallEpoch !== version);
    } catch (error) {
      if (error instanceof TranscribingPolicyRefused && error.unregisteredDocumentId) {
        const noteId = error.unregisteredDocumentId;
        const ready = () => recordingEpoch === version + 1 && expiredCallEpoch !== version;
        const startup = operations.get("start") ?? operations.get("replace");
        const releaseCall = startup && retainPolicyCall(captureCall, contextCurrent);
        void startup?.work
          .then(() =>
            offerPolicyResume(
              run,
              noteId,
              meeting,
              captureCall,
              error.decision,
              ready,
              contextCurrent,
            ),
          )
          .finally(releaseCall)
          .catch(report);
      }
      throw error;
    } finally {
      if (current(run) && flowOwner === run) {
        captureStarting = false;
        startingNote = undefined;
        revealNewRecordingNote = false;
        if (!recording) clearCallEnd();
        syncCaptureDetection();
      }
    }
  };
  const offerEligible = (offer: DetectionNotice) => {
    const meeting = meetingFor(offer);
    return (
      !offersSuppressed() &&
      noticeAllowed(offer.event) &&
      (!meeting || currentCalendarMeeting(meeting)) &&
      (offer.event.source !== "calendar" ||
        (freshCalendarReminder(offer.event.meeting as Record<string, unknown>) &&
          !calendarReminderExpired(offer)))
    );
  };
  const validateOffer = async (offer: DetectionNotice, run: Owner, expiresAt?: number) => {
    assertCurrent(run);
    const stillOffered = () =>
      pendingNotice === offer && (expiresAt === undefined || Date.now() < expiresAt);
    try {
      if (!stillOffered()) throw new Error("Meeting notice expired");
      await offer.authorize();
      assertCurrent(run);
      if (!stillOffered() || !offerEligible(offer)) throw new Error("Meeting notice expired");
    } catch (error) {
      if (clearPendingNotice(offer)) surfaces?.hideNotice(false, offer);
      throw error;
    }
  };
  const startRecording = (
    expected = owner,
    intent: RecordingIntent = "manual",
    offer?: RecordingOffer,
    automatic = false,
  ) => {
    const notice = offer?.notice;
    if ((intent === "offer" || intent === "open" || automatic) && !notice)
      return Promise.reject(new Error("Meeting notice expired"));
    const meeting = notice && meetingFor(notice);
    const eventId = calendarEventId(meeting);
    const version = offerVersion;
    const expectedStart = meeting?.scheduledStart ?? meeting?.scheduled_start;
    const autoStartToken = autoStartRevision;
    const autoStartCurrent = () =>
      !!notice &&
      version === offerVersion &&
      autoStartToken === autoStartRevision &&
      autoStartAllowed(notice);
    let linkedNote: string | undefined;
    let consumed = false;
    let enteredBegin = false;
    const expired = () => offer?.expiresAt !== undefined && Date.now() >= offer.expiresAt;
    const validate = (run: Owner) => notice && validateOffer(notice, run, offer?.expiresAt);
    const resolveLinkedNote = async (run: Owner) => {
      if (
        !eventId ||
        typeof expectedStart !== "string" ||
        !options.calendarNoteFor ||
        !flow.startForNote
      )
        throw new Error("Meeting note unavailable");
      const id = await options.calendarNoteFor(eventId, expectedStart);
      if (!id) throw new Error("Meeting note unavailable");
      await authorize(run);
      await validate(run);
      return id;
    };
    return startCapture([expected, intent, notice, automatic], {
      replace: !automatic && notice?.event.source === "calendar",
      automatic,
      ...(automatic ? { startupCurrent: autoStartCurrent } : {}),
      async prepare(run, _isCurrent, replacing) {
        if (replacing && !canReplaceRecording(notice))
          throw new Error("A meeting is already recording");
        await validate(run);
        if (replacing && eventId) linkedNote = await resolveLinkedNote(run);
      },
      async begin(run, isCurrent, replacing) {
        enteredBegin = true;
        if (replacing) await validate(run);
        const creation = offer && offerCreations.get(offer);
        linkedNote ??= eventId ? await resolveLinkedNote(run) : creation?.noteId;
        const startupCurrent = () => isCurrent() && (!notice || offerEligible(notice));
        if (!startupCurrent()) throw new Error("Meeting session changed");
        consumed = true;
        await beginCapture(
          run,
          {
            meeting,
            notice,
            ...(linkedNote ? { note: linkedNote } : {}),
            reveal: intent === "open" || intent === "fresh",
            startupCurrent,
          },
          async (isCallCurrent) => {
            const captureCurrent = () => isCallCurrent() && startupCurrent();
            if (linkedNote && flow.startForNote) {
              await flow.startForNote(linkedNote, run.identity, captureCurrent);
              if (intent === "open" && current(run)) options.openNote(linkedNote);
              return;
            }
            const title =
              options.newNoteTitle?.slice(0, 500) ??
              (typeof meeting?.title === "string" ? meeting.title.slice(0, 500) : "");
            const draft = offer && (creation ?? { clientCaptureId: NodeCrypto.randomUUID() });
            if (offer && draft) offerCreations.set(offer, draft);
            await flow.startNew(
              title,
              run.identity,
              captureCurrent,
              draft && {
                clientCaptureId: draft.clientCaptureId,
                onCreated(id) {
                  draft.noteId = id;
                },
              },
            );
          },
        );
      },
      async onFailure(isCurrent) {
        if (automatic || !offer || !notice || !current(expected)) return;
        if (intent === "offer") await surfaces?.recordingStartFailed?.(notice);
        const restorable = () =>
          isCurrent() &&
          version === offerVersion &&
          (consumed || pendingNotice === notice) &&
          !expired() &&
          offerEligible(notice);
        if (restorable()) {
          if (intent === "open" && !enteredBegin) return;
          try {
            await notice.authorize();
            await authorize(expected);
            if (restorable()) {
              pendingNotice = notice;
              offer.autoStart = false;
              await surfaces?.showAskToRecord(offer);
              return;
            }
          } catch (error) {
            if (current(expected) && restorable()) report(error);
          }
        }
        if (clearPendingNotice(notice)) surfaces?.hideNotice(false, notice);
      },
    });
  };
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
  const safe = (action: () => Promise<void>) => () => action().catch(report);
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
  const recoverRecording = (run: Owner) => {
    void flow
      .recover?.(run.identity)
      .then((reason) => {
        if (reason && current(run) && !flowOwner && !captureOperationBusy())
          options.onState?.("ready", reason);
      })
      .catch(report);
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
          captureBusy,
          canAutoStartOffer: (offer) =>
            current(run) && pendingNotice === offer && autoStartAllowed(offer),
          authorizeOffer: (offer) => validateOffer(offer, run),
          callDetectedFor: (joinUrl) =>
            [...activeCalls.values()].some(({ event }) => callMatchesJoin(event, joinUrl)),
          actions: {
            newNote: safe(() => newNote(run)),
            enableSpeakerTags: safe(async () => {
              if (recording && recordingId && options.speakerTagsPermissionNeeded?.())
                await options.setupSpeakerTags?.();
            }),
            dismissSpeakerTags: safe(async () => {
              const note = recordingNote;
              if (!recording || !note) return;
              dismissedSpeakerTags.add(note);
              void draw();
              await settingsTransaction(async () => {
                const validate = async () => {
                  await authorizePreferences(run);
                };
                await validate();
                const notes = notificationPreferences.speakerTagsDismissedNotes ?? [];
                if (notes.includes(note)) return;
                const next = {
                  ...notificationPreferences,
                  speakerTagsDismissedNotes: [...notes, note].slice(-256),
                };
                await preferenceStore?.saveV2?.(next, validate);
                await validate();
                notificationPreferences = next;
                dismissedSpeakerTags.delete(note);
              });
            }),
            startFreshRecording: safe(() => startRecording(run, "fresh")),
            openRecordingNotice: (offer) => startRecording(run, "open", offer).catch(report),
            startRecording: (offer, automatic) =>
              startRecording(run, offer ? "offer" : "manual", offer, automatic)
                .catch(async (error) => {
                  if (automatic && offer?.notice && current(run)) {
                    clearPendingNotice(offer.notice);
                    await surfaces?.recordingStartFailed?.(offer.notice);
                    surfaces?.hideNotice(false, offer.notice);
                  }
                  report(error);
                })
                .catch(report),
            stopRecording: safe(() => {
              mark("stop.requested", { reason: "user", note: recordingNote });
              return finish(run);
            }),
            requestOffRecord: (id) => {
              if (flowOwner === run && recordingId === id && recordingNote)
                void requestOffRecord(recordingNote, id, alwaysCurrent).catch(report);
            },
            actOnOffRecord: (action, id) => {
              if (offRecord?.owner === run)
                void actOnOffRecord(action, id, alwaysCurrent).catch(report);
            },
            inactivityKeep: safe(async () => {
              const warning = inactivityWarning;
              await authorize(run);
              if (warning && inactivityWarning === warning) armInactivity();
            }),
            inactivityStop: safe(async () => {
              const warning = inactivityWarning;
              await authorize(run);
              if (!warning || inactivityWarning !== warning) return;
              mark("stop.requested", {
                reason: "user_stopped_from_inactivity_warning",
                note: recordingNote,
              });
              await finish(run, recordingEpoch);
            }),
            inactivityResume: (id) => actOnInactivityStop("resume", id).catch(report),
            inactivityDismiss: (id) => {
              void actOnInactivityStop("dismiss", id).catch(report);
            },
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
            offerClosed: (reason, offer) => {
              if (!offer || !current(run)) return;
              clearPendingNotice(offer);
              mark(`offer.${reason}`, {
                source: offer.event.source,
                platform: offer.event.platform,
              });
            },
            openSettings: safe(async () => {
              await authorize(run);
              assertCurrent(run);
              options.openSettings();
            }),
            openNotificationSettings: async () => {
              const notice = pendingNotice;
              try {
                await authorize(run);
                assertCurrent(run);
                if (pendingNotice === notice) {
                  pendingNotice = undefined;
                  clearCallNoticeTimer();
                }
                (options.openNotificationSettings ?? options.openSettings)();
              } catch (error) {
                report(error);
              }
            },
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
        recoverRecording(run);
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
    const changed = JSON.stringify(calendarSnapshot) !== JSON.stringify(snapshot);
    calendarSnapshot = snapshot;
    if (changed) {
      calendarRevision++;
      recheckRecordingPolicy?.();
    }
    const selected = preferences.calendarIds;
    const visible =
      selected === null
        ? snapshot
        : snapshot.filter(
            (event) => typeof event.calendarId === "string" && selected.includes(event.calendarId),
          );
    const notice = pendingNotice;
    const meeting = notice && meetingFor(notice);
    if (notice && meeting && !currentCalendarMeeting(meeting) && clearPendingNotice(notice))
      surfaces?.hideNotice(false, notice);
    if (detection.owner()) {
      const eligible = (notificationPreferences.scheduledNotifications ? visible : [])
        .filter((event) => event.notificationEligible === true)
        .map(({ notificationEligible: _eligibility, ...event }) => event);
      await detection.updateCalendar(eligible);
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
    void recheckViewedReminder().catch(report);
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
    meeting?: Record<string, unknown>,
    startupCurrent = alwaysCurrent,
    replace = false,
    verifyForeground?: () => Promise<void>,
    call?: string | null,
    requireOwner = false,
    policyToResume?: TranscribingPolicyNotice,
  ) =>
    startCapture(
      [
        owner,
        "note",
        id,
        meeting,
        startupCurrent,
        verifyForeground,
        call,
        requireOwner,
        policyToResume,
      ],
      {
        replace,
        note: id,
        startupCurrent,
        async prepare(run, isCurrent, replacing) {
          if (!flow.startForNote) throw new Error("Calendar capture unavailable");
          if (replacing && recording) {
            await verifyMeetingNote(run.session, options.origin, id, true, isCurrent);
            await authorize(run);
          }
        },
        async begin(run, isCurrent) {
          await beginCapture(
            run,
            { meeting, note: id, call, startupCurrent: isCurrent },
            (isCallCurrent) =>
              flow.startForNote!(
                id,
                run.identity,
                () => isCallCurrent() && isCurrent(),
                requireOwner || replace || verifyForeground !== undefined,
                verifyForeground,
                policyToResume,
              ),
          );
        },
      },
    );
  const ownedCapture = async (id: string) => {
    const run = flowOwner;
    const version = recordingEpoch;
    if (!run || captureNote !== id) return;
    await authorize(run);
    if (recordingEpoch === version && captureNote === id) return { run, version };
  };
  async function requestOffRecord(
    noteId: string,
    expectedClientRecordingId: string,
    pageCurrent: () => boolean,
  ) {
    const run = assertCurrent(flowOwner);
    const version = recordingEpoch;
    const captureCurrent = () =>
      current(run) &&
      flowOwner === run &&
      recordingEpoch === version &&
      captureNote === noteId &&
      recordingNote === noteId &&
      recordingId === expectedClientRecordingId &&
      capturePhase === "recording";
    if (!pageCurrent()) throw new Error("Meeting session changed");
    if (!expectedClientRecordingId || !captureCurrent())
      throw new Error("This note is not recording");
    await authorize(run);
    if (!pageCurrent()) throw new Error("Meeting session changed");
    if (!captureCurrent()) throw new Error("This note is not recording");
    if (
      offRecord?.owner === run &&
      offRecord.version === version &&
      offRecord.noteId === noteId &&
      offRecord.recordingId === expectedClientRecordingId
    )
      return;
    if (
      systemSleeping ||
      forcedQuit ||
      captureOperationBusy() ||
      callEndTimer ||
      !flow.holdOffRecord
    )
      throw new Error("This note is not recording");
    const prompt: OffRecordSession = {
      notice: { kind: "prompt", id: NodeCrypto.randomUUID(), keepsAt: 0 },
      owner: run,
      noteId,
      recordingId: expectedClientRecordingId,
      version,
      call: recordingCall,
      joinUrl: recordingJoinUrl,
      eventId: recordingEventId,
    };
    offRecord = prompt;
    try {
      await flow.holdOffRecord(expectedClientRecordingId);
    } catch (error) {
      if (offRecord === prompt && captureCurrent())
        await finish(run, version, undefined, "off_record_requested").catch(report);
      throw error;
    }
    if (offRecord !== prompt || !captureCurrent()) return;
    const timeout = 30_000;
    prompt.notice = { ...prompt.notice, kind: "prompt", keepsAt: Date.now() + timeout };
    prompt.ready = true;
    prompt.timeout = setTimeout(() => {
      if (prompt.responding) prompt.keepAfterResponse = true;
      else void actOnOffRecord("keep", prompt.notice.id, alwaysCurrent).catch(report);
    }, timeout);
    prompt.timeout.unref();
    await draw();
  }
  async function actOnOffRecord(action: OffRecordAction, id: string, pageCurrent: () => boolean) {
    const pause = offRecord;
    if (
      !pause?.ready ||
      pause.notice.id !== id ||
      pause.responding ||
      systemSleeping ||
      forcedQuit ||
      !current(pause.owner) ||
      !pageCurrent()
    )
      return;
    if (pause.notice.kind === "prompt") {
      if (action !== "keep" && action !== "pause") return;
      if (recordingId !== pause.recordingId || capturePhase !== "recording") return;
      if (action === "pause" && captureOperationBusy()) return;
      pause.responding = true;
      try {
        if (action === "keep") {
          await authorize(pause.owner);
          if (offRecord !== pause || !pageCurrent() || capturePhase !== "recording") return;
          await flow.releaseOffRecord?.(pause.recordingId);
          if (offRecord === pause) clearOffRecord();
        } else {
          clearTimeout(pause.timeout);
          delete pause.ready;
          pause.notice = { kind: "paused", id };
          mark("stop.requested", { reason: "off_record_requested", note: pause.noteId });
          await finish(pause.owner, recordingEpoch, undefined, "off_record_requested");
        }
      } finally {
        delete pause.responding;
        if (pause.keepAfterResponse && offRecord === pause && pause.notice.kind === "prompt") {
          delete pause.keepAfterResponse;
          void actOnOffRecord("keep", id, alwaysCurrent).catch(report);
        }
        await draw();
      }
    } else if (action === "dismiss") {
      pause.notice = { ...pause.notice, dismissed: true };
      await draw();
    } else if (action === "resume" && !pause.callEnd && !isCaptureBusy()) {
      const isCurrent = () => offRecord === pause && current(pause.owner) && pageCurrent();
      pause.responding = true;
      try {
        await startRecordingNote(
          pause.noteId,
          { id: pause.eventId, joinUrl: pause.joinUrl },
          isCurrent,
          false,
          undefined,
          pause.call ?? null,
          true,
        );
      } finally {
        delete pause.responding;
      }
    }
  }
  const stopPausedNote = async (pause: OffRecordSession) => {
    clearOffRecord();
    syncCaptureDetection();
    await Promise.all([
      draw(),
      pendingFinish || operations.has("finish") ? finish(pause.owner) : undefined,
    ]);
  };
  const inactivityOutcome = async (noteId: string) => {
    const outcome = inactivityStop;
    if (outcome?.noteId !== noteId || !current(outcome.owner)) return;
    try {
      await authorize(outcome.owner);
    } catch (error) {
      if (isConfirmedRevocation(error)) return;
      throw error;
    }
    if (inactivityStop === outcome && current(outcome.owner)) return outcome.notice;
  };
  async function actOnInactivityStop(
    action: "dismiss" | "resume",
    id: string,
    pageCurrent = alwaysCurrent,
  ) {
    const outcome = inactivityStop;
    if (outcome?.notice.id !== id || !pageCurrent()) return;
    const run = await authorize(outcome.owner);
    if (inactivityStop !== outcome || !pageCurrent()) return;
    if (action === "resume") {
      if (resumingInactivityStop === outcome || captureOperationBusy()) return;
      if (!recording) {
        const detection = outcome.detection;
        const key = detection && sourceKey(detection.event);
        const call = key !== undefined && activeCalls.get(key) === detection ? key : null;
        resumingInactivityStop = outcome;
        try {
          await startRecordingNote(
            outcome.noteId,
            undefined,
            () =>
              current(run) &&
              inactivityStop === outcome &&
              pageCurrent() &&
              (call === null || activeCalls.get(call) === detection),
            false,
            undefined,
            call,
          );
        } finally {
          if (resumingInactivityStop === outcome) resumingInactivityStop = undefined;
        }
      }
    }
    if (inactivityStop === outcome) {
      clearInactivityStop();
      await draw();
    }
  }
  function legacyPreferences(value: MeetingPreferencesV2): MeetingPreferences {
    return parseMeetingPreferences({
      version: 1,
      autoDetect: value.autoDetect,
      notificationLeadSeconds: value.notificationLeadSeconds,
      systemAudio: value.systemAudio,
      transcriptionLanguage: value.transcriptionLanguage,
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
        next.silencedAppIds.length ||
        next.autoStartDetectedMeetings
      )
        throw new Error("Notification settings storage unavailable");
      await store.save(legacyPreferences(next), validate);
    }
    await validate();
    const autoStartChanged =
      notificationPreferences.autoStartDetectedMeetings !== next.autoStartDetectedMeetings;
    if (autoStartChanged) autoStartRevision++;
    notificationPreferences = migrateMeetingPreferences(next);
    preferences = legacyPreferences(next);
    preferenceRevision = NodeCrypto.randomUUID();
    if (
      pendingNotice &&
      (!noticeAllowed(pendingNotice.event) ||
        (autoStartChanged && pendingNotice.event.source !== "calendar"))
    ) {
      pendingNotice = undefined;
      clearCallNoticeTimer();
      surfaces?.hideNotice();
    }
    // Preferences can be edited before activation; never start native work on that path.
    if (!current(run)) return;
    await syncDetection();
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
    async captureSnapshot(noteId: string) {
      const capture = await ownedCapture(noteId);
      if (!capture || capture.version !== recordingEpoch || !current(capture.run)) return;
      return { clientRecordingId: recording && recordingNote === noteId ? recordingId : undefined };
    },
    requestOffRecord,
    async offRecordNotice(noteId: string) {
      const pause = offRecord;
      if (!pause?.ready || pause.noteId !== noteId || !current(pause.owner)) return;
      try {
        await authorize(pause.owner);
      } catch (error) {
        if (isConfirmedRevocation(error)) return;
        throw error;
      }
      if (offRecord === pause && current(pause.owner)) return pause.notice;
    },
    actOnOffRecord(
      action: OffRecordAction,
      noteId: string,
      id: string,
      pageCurrent: () => boolean,
    ) {
      if (offRecord?.noteId !== noteId) return Promise.resolve();
      return actOnOffRecord(action, id, pageCurrent);
    },
    async finishRecordingNote(id: string, isCurrent: () => boolean) {
      const pause = offRecord;
      if (pause?.notice.kind === "paused" && pause.noteId === id) {
        await authorize(pause.owner);
        if (!isCurrent()) throw new Error("Meeting session changed");
        if (offRecord === pause) return stopPausedNote(pause);
      }
      const capture = await ownedCapture(id);
      if (!isCurrent()) throw new Error("Meeting session changed");
      if (!capture || capture.version !== recordingEpoch || !current(capture.run))
        throw new Error("This note is not recording");
      mark("stop.requested", { reason: "user", note: recordingNote });
      await finish(capture.run, capture.version);
    },
    isCaptureBusy,
    hasStoppedCapture: (noteId: string) => stoppedNotes.has(noteId),
    async preferences(): Promise<MeetingPreferences> {
      await authorize();
      return parseMeetingPreferences(preferences);
    },
    async updatePreferences(input: unknown): Promise<MeetingPreferences> {
      const run = await authorize();
      return settingsTransaction(async () => {
        await authorize(run);
        const next = parseMeetingPreferences(input, preferences.transcriptionLanguage);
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
    async startFreshRecording() {
      if ((recording || pendingFinish) && !operations.has("replace")) return;
      const session = options.session();
      if (!current()) await enable();
      const run = owner;
      if (!current(run) || run.session !== session) throw new MeetingIdentityRevokedError();
      await startRecording(run, "fresh");
    },
    startRecordingNote: (
      id: string,
      meeting?: Record<string, unknown>,
      startupCurrent?: () => boolean,
      replace?: boolean,
      verifyForeground?: () => Promise<void>,
    ) => startRecordingNote(id, meeting, startupCurrent, replace, verifyForeground),
    finish: (reason: "user" | "quit" = "user") => {
      mark("stop.requested", { reason, note: recordingNote });
      if (
        offRecord?.notice.kind === "paused" &&
        current(offRecord.owner) &&
        (reason === "quit" || !pendingFinish)
      )
        return stopPausedNote(offRecord);
      return finish();
    },
    /** Live meeting capture: starting, recording (with audio capture open), or an active, undismissed off-record pause. */
    captureActive() {
      if (disposed || forcedQuit) return false;
      const activeRun = current(flowOwner);
      const activePause =
        offRecord?.notice.kind === "paused" &&
        offRecord.ready === true &&
        offRecord.notice.dismissed !== true &&
        current(offRecord.owner);
      return (
        (activeRun && recording && !captureClosed) ||
        (captureStarting && current()) ||
        Boolean(activePause)
      );
    },
    finishForQuit() {
      const run = flowOwner;
      const version = recordingEpoch;
      if (!recording || !current(run)) return;
      return async () => {
        if (!current(run) || recordingEpoch !== version) return !recording && current(run);
        mark("stop.requested", { reason: "quit", note: recordingNote });
        if (offRecord?.notice.kind === "paused" && offRecord.owner === run)
          await stopPausedNote(offRecord);
        else await finish(run, version);
        return true;
      };
    },
    systemWillSleep,
    systemDidWake,
    lockScreen() {
      screenLocked = true;
      policyPrompt?.abort();
      offerVersion++;
      hidePendingNotice();
    },
    async unlockScreen() {
      screenLocked = false;
      recheckRecordingPolicy?.();
      if (!current() || forcedQuit) return;
      if (options.refreshCalendarOnUnlock) {
        await authorize();
        await options.refreshCalendarOnUnlock();
      } else if (options.calendarPolling !== false) {
        await refreshCalendar();
      }
    },
    prepareForcedQuit(source: "update" | "system") {
      if (forcedQuit) {
        if (source === "system") forcedQuit.source = source;
        return forcedQuit.work;
      }
      const intent = stopOffRecordPrompt();
      const work = Promise.resolve().then(async () => {
        startEpoch++;
        policyPrompt?.abort();
        clearSleepStop();
        clearFinishRetry();
        hidePendingNotice();
        clearCallEnd();
        clearInactivity();
        stopLiveReads();
        if (recording || captureStarting || pendingFinish)
          mark("stop.requested", { reason: "app_shutdown", source, note: captureNote });
        await flow.prepareForcedQuit?.(intent);
      });
      forcedQuit = { source, work };
      return work;
    },
    async cancelForcedQuit() {
      const request = forcedQuit;
      if (request?.source !== "update") return;
      await request.work.catch(report);
      if (forcedQuit !== request || request.source !== "update") return;
      flow.cancelForcedQuit?.();
      forcedQuit = undefined;
      const run = owner;
      if (!current(run)) return;
      if (flowOwner === run) {
        flowOwner = undefined;
        recording = false;
        pendingFinish = false;
        capturePhase = "ready";
        captureNote = undefined;
        captureOffer = undefined;
        recordingCall = undefined;
        recordingJoinUrl = undefined;
        recordingEventId = undefined;
        recordingEventEnd = undefined;
        recordingEpoch++;
        if (offRecord && !offRecord.ready) clearOffRecord();
        clearLive();
        syncCaptureDetection();
        options.onState?.("ready");
      }
      recoverRecording(run);
      await draw();
    },
    refreshLiveNote,
    refreshSpeakerTags: draw,
    inactivityOutcome,
    actOnInactivityOutcome(
      action: "dismiss" | "resume",
      noteId: string,
      outcomeId: string,
      pageCurrent: () => boolean,
    ) {
      if (inactivityStop?.noteId !== noteId) return Promise.resolve();
      return actOnInactivityStop(action, outcomeId, pageCurrent);
    },
    newNote: () => newNote(),
    revoke,
    updateCalendar,
    refreshCalendar,
    recheckViewedReminder,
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
    async sampleCorner(point: { x: number; y: number }) {
      if (!current()) return;
      await surfaces?.sampleCorner(point);
    },
    dispose() {
      // Revocation deletes account audio. Disposal must preserve it for recovery.
      disposing ??= (async () => {
        mark("shutdown", { recording, note: recordingNote });
        disposed = true;
        policyPrompt?.abort();
        stopLiveReads();
        clearSleepStop();
        clearCallEnd();
        clearFinishRetry();
        clearInactivityState();
        clearOffRecord();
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
