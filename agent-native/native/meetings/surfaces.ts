import type { TranscribingPolicyNotice } from "./transcribing-policy.ts";
import {
  renderMeetingSurface,
  renderMeetingSurfaceBody,
  surfaceMorphScript,
  type SurfaceMenuEntry,
} from "./surface-components.ts";
import { notificationApplicationLabel } from "./notification-applications.ts";
import type { MeetingAudioLevels } from "./audio-levels.ts";
import type { LiveMeetingNote } from "./live-note.ts";
import type { DetectionNotice } from "./detection.ts";
/** Background-only meeting surfaces. The host owns Electron objects and the action implementations. */
export interface SurfaceWindow {
  webContents: {
    executeJavaScript?(script: string): Promise<unknown>;
    on(
      event: "will-navigate",
      listener: (event: { preventDefault(): void }, url: string) => void,
    ): void;
    setWindowOpenHandler?(handler: () => { action: "deny" }): void;
  };
  setFocusable(value: boolean): void;
  setIgnoreMouseEvents?(ignore: boolean, options?: { forward: boolean }): void;
  setAlwaysOnTop?(value: boolean, level?: "floating" | "screen-saver" | "pop-up-menu"): void;
  setVisibleOnAllWorkspaces?(
    value: boolean,
    options: { visibleOnFullScreen: boolean; skipTransformProcessType: boolean },
  ): void;
  setBounds(bounds: { x: number; y: number; width: number; height: number }): void;
  once?(event: "ready-to-show", listener: () => void): void;
  showInactive(): void;
  hide(): void;
  loadURL(url: string): Promise<unknown>;
  isDestroyed(): boolean;
  destroy(): void;
}
export interface SurfaceWindowOptions {
  type?: "panel";
  hiddenInMissionControl?: boolean;
  roundedCorners?: false;
  hasShadow?: false;
  movable?: boolean;
  minimizable?: false;
  maximizable?: false;
  fullscreenable?: false;
  backgroundColor?: "#00000000";
  acceptFirstMouse?: boolean;
  enableLargerThanScreen?: boolean;
  width: number;
  height: number;
  show: false;
  frame: false;
  transparent: true;
  focusable: boolean;
  resizable: false;
  skipTaskbar: true;
  alwaysOnTop: true;
  webPreferences: {
    devTools?: false;
    nodeIntegration: false;
    contextIsolation: true;
    sandbox: true;
    webSecurity: true;
    focusOnNavigation: false;
  };
}
export const meetingPanelOptions = (platform?: string) =>
  ({
    ...(platform === "darwin" ? { type: "panel" as const, hiddenInMissionControl: true } : {}),
    roundedCorners: false,
    hasShadow: false,
    movable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    backgroundColor: "#00000000",
  }) as const;

/** Which surfaces may take keyboard focus: the clickable cards, plus a Quick Chat that can submit. */
function meetingSurfaceFocusable(
  kind: Kind,
  options: { platform?: string; actions: { submitQuickChat?: unknown } },
): boolean {
  if (kind === "transcript") return true;
  if (kind === "notice" || kind === "offer" || kind === "dock")
    return options.platform === "darwin";
  return kind === "quick" && !!options.actions.submitQuickChat;
}

export function configureMeetingPanel(
  window: SurfaceWindow,
  level: "floating" | "screen-saver" | "pop-up-menu",
  platform?: string,
) {
  if (platform !== "darwin") return;
  window.setAlwaysOnTop?.(true, level);
  window.setVisibleOnAllWorkspaces?.(true, {
    visibleOnFullScreen: true,
    skipTransformProcessType: true,
  });
}

export interface MeetingItem {
  id: string;
  title: string;
  startAt?: string;
}
export interface RecordingOffer {
  title: string;
  phase?: "upcoming" | "started";
  startsAt?: number | undefined;
  body?: string | undefined;
  calendar?: boolean | undefined;
  callTitle?: string | undefined;
  joinApp?: string | undefined;
  joinUrl?: string | undefined;
  detectedApp?: string | undefined;
  notice?: DetectionNotice;
  expiresAt?: number;
  autoStart?: boolean;
}
export type OffRecordNotice =
  | { kind: "prompt"; id: string; keepsAt: number }
  | { kind: "paused"; id: string; dismissed?: true };
export type OffRecordAction = "keep" | "pause" | "resume" | "dismiss";

export interface SurfaceActions {
  newNote(): void;
  enableSpeakerTags?(): void;
  dismissSpeakerTags?(): void;
  startRecording(offer?: RecordingOffer, automatic?: boolean): void | Promise<void>;
  startFreshRecording(): void;
  openRecordingNotice(offer?: RecordingOffer): void | Promise<void>;
  stopRecording(): void;
  requestOffRecord?(recordingId: string): void;
  actOnOffRecord?(action: OffRecordAction, id: string): void;
  openNotes(): void;
  openSettings(): void;
  openNotificationSettings(): void | Promise<void>;
  openMeeting(id: string): void;
  /** Optional: the shell owns no product widget, so it no longer wires a Chat action here. */
  openQuickChat?(): void;
  submitQuickChat?(prompt: string): void | Promise<void>;
  /** The person said they are still there; the host re-arms its inactivity timers. */
  inactivityKeep?(): void;
  /** Resume transcribing after an inactivity auto-stop. */
  inactivityResume?(id: string): void | Promise<void>;
  inactivityStop?(): void;
  /** Dismiss the auto-stop toast. */
  inactivityDismiss?(id: string): void;
  /**
   * `Turn off notifications for <app>` on a detected notice. The original stores the triggering app in
   * `silencedAppIdsForImpromptuNotifications` (main index.js 157641-157647, `turn_off_notifications_for_app`).
   */
  silenceDetectedApp?(id: string): void;
  offerClosed?(reason: "dismissed" | "expired" | "muted", offer?: DetectionNotice): void;
}
export interface MenuEntry {
  label: string;
  enabled?: boolean;
  click?: () => void;
  type?: "separator";
}
export interface MeetingSurfacesOptions {
  platform?: string;
  appName?: string;
  readMeetingAppIcon?(key: string): Promise<string | undefined>;
  createWindow(options: SurfaceWindowOptions): SurfaceWindow;
  tray: {
    setTitle(title: string): void;
    setContextMenu(entries: MenuEntry[]): void;
    destroy(): void;
  };
  actions: SurfaceActions;
  /** Current work area, supplied by the host without requesting permissions. */
  workArea(): { x: number; y: number; width: number; height: number };
  /** Full display bounds of the active display; the nub anchors to these, not the work area. */
  displayBounds?(point?: { x: number; y: number }): {
    x: number;
    y: number;
    width: number;
    height: number;
  };
  /** Product widget display, retained independently of pointer movement. */
  widgetDisplay?(): {
    workArea: { x: number; y: number; width: number; height: number };
    bounds: { x: number; y: number; width: number; height: number };
  };
  cursorPoint?(): { x: number; y: number };
  /** One line per lifecycle decision, so a vanished widget always says why. */
  log?(line: string): void;
  /** Opens the meeting link the notice offers to join. Absent means the notice cannot join. */
  openJoinUrl?(
    url: string,
    authorize: () => Promise<void>,
    canLaunch: () => boolean,
  ): void | Promise<void>;
  /**
   * Whether the client the join link points at is already in a call. A press must not reopen a meeting
   * the person is already in: the note starts, the client is left alone. Absent means never ask.
   */
  meetingClientInCall?(joinUrl: string): Promise<boolean>;
  captureBusy?(offer?: DetectionNotice): boolean;
  authorizeOffer?(offer: DetectionNotice): Promise<void>;
  canAutoStartOffer?(offer: DetectionNotice): boolean;
  /** Revocation is checked again when a stored menu or navigation callback fires. */
  isOwnerCurrent(): boolean;
  backgroundProof?: boolean;
  /** Account rollout assignment; the source fallback retains the notice variant. */
  compactCallOffers?: boolean;
}
export interface MeetingSurfaces {
  setAudioLevels?(levels: MeetingAudioLevels | null): void;
  refreshGeometry?(): void;
  /**
   * The app's main window took or lost focus. The reference hides the floating pill while its main
   * window is focused, even mid-recording (main index.js 166041-166043: `u.on('focus', () =>
   * { T9(), Uk() || Jk(), hD() })`, where `Uk()` is only the offer, the assistant and the off-record
   * prompt - not the recording). The recording itself keeps running; only the pill goes away.
   */
  setAppFocused?(focused: boolean): void;
  update(state: {
    upcoming: MeetingItem[];
    recording: boolean;
    starting?: boolean;
    stopping?: boolean;
    pendingFinish?: boolean;
    offRecord?: OffRecordNotice;
    offRecordRecordingId?: string;
    liveNote?: LiveMeetingNote;
    speakerTagsPermissionNeeded?: boolean;
    /**
     * "Are you still there?" - the original warns after a quiet period and can stop on its own.
     * `autoStopAt` is the epoch ms it will stop at, or null when no auto-stop is configured
     * (90616dbf…:301066-301160 arms both timers; the warning body picks its copy from this).
     */
    inactivityWarning?: { autoStopAt: number | null } | null;
    /** The auto-stop toast: `Transcription stopped after N minutes of inactivity`. */
    inactivityStop?: { id: string; minutes: number } | null;
    /**
     * Transcription is in an error/unavailable state while a note is still open. The original keeps
     * the nub up in that state and swaps its capture indicator for a spinner, with a `!` warning badge
     * on the pill (nub 6959-6972, 6025-6033, 8345-8346) - it never hides the widget.
     */
    transcriptionWarning?: string;
  }): Promise<void>;
  showAskToRecord(offer: RecordingOffer): Promise<void>;
  showTranscribingPolicy?(
    decision: TranscribingPolicyNotice,
    signal: AbortSignal,
  ): Promise<boolean>;
  showReminder(title: string): Promise<void>;
  showEndPrompt(title: string): Promise<void>;
  showCallEnded?(openNote: () => void): Promise<void>;
  enableHotCorner(enabled: boolean): void;
  sampleCorner(point: { x: number; y: number }): Promise<void>;
  showQuickChat(): Promise<void>;
  showHotCorner(): Promise<void>;
  hideNotice(preserveConsent?: boolean, offer?: DetectionNotice): void;
  refreshOfferStart?(): void;
  recordingStartFailed?(notice?: DetectionNotice): Promise<void>;
  revoke(): void;
  dispose(): void;
}
type Kind = "dock" | "notice" | "quick" | "corner" | "transcript" | "offer";
const dimensions: Record<Kind, [number, number]> = {
  dock: [42, 70],
  // 338x350 is the original's own transcript window, measured from its capture: the CGWindow image is
  // exactly 676x700 px at DPR 2 and the panel card inside it is 330x342, i.e. the window is the card
  // plus a 4 pt edge gap. It was 300 wide here, 38 pt narrower than the app it replicates.
  transcript: [338, 350],
  offer: [147, 184],
  notice: [404, 104],
  quick: [620, 104],
  corner: [260, 260],
};
/** All content is local. Navigation is intercepted against a fixed action allowlist. */
const OFFER_DURATION_MS = 20_000;
const AUTO_START_EASE_OUT_98_PERCENT_MS = 17_824;

export function bootMeetingSurfaces(options: MeetingSurfacesOptions): MeetingSurfaces {
  let disposed = false,
    generation = 0;
  let cornerEnabled = false;
  let cornerInside = false;
  let cornerDisplay: ReturnType<NonNullable<MeetingSurfacesOptions["displayBounds"]>> | undefined;
  let cornerHide: ReturnType<typeof setTimeout> | undefined;
  const clearCornerHide = () => {
    if (cornerHide) clearTimeout(cornerHide);
    cornerHide = undefined;
  };
  const cornerBusy = () =>
    !!(
      lastState?.recording ||
      lastState?.starting ||
      lastState?.pendingFinish ||
      optimisticRecording
    );
  let noticeToken = 0;
  let openFinishedNote: (() => void) | undefined;
  let finishNoticePaint: (() => void) | undefined;
  let launchPending: number | undefined;
  let noticePhaseTimer: ReturnType<typeof setTimeout> | undefined;
  let noticeExpiry: ReturnType<typeof setTimeout> | undefined;
  let recordingOffer = false;
  let compactOffer = false;
  let offerConsent = false;
  let consentReady = false;
  let consentTimer: ReturnType<typeof setTimeout> | undefined;
  let consentAnimation: ReturnType<typeof setInterval> | undefined;
  const stopConsentAnimation = () => {
    if (consentAnimation) clearInterval(consentAnimation);
    consentAnimation = undefined;
  };
  // The source animates the recording meter on its own when the mic level is not available yet:
  // `playing && gain === undefined` falls through to `0.3 + Math.random() * 0.5` every 200 ms
  // (nub chunk 470-495, Ht = 200). Without it the pill reads as three static dots, not a live meter.
  let dockMeterAnimation: ReturnType<typeof setInterval> | undefined;
  const stopDockMeter = () => {
    if (dockMeterAnimation) clearInterval(dockMeterAnimation);
    dockMeterAnimation = undefined;
  };
  // The notice's primary label is the source's rule, not a status word: "Join <conference>" when the
  // event carries a join link, otherwise "Take notes" (notification chunk 986 and 2228,
  // `M ? \`Join ${P ?? "Meeting"}\` : \`Take notes\``). Our calendar rows carry a join URL, not the
  // conference name, so the caller resolves the app from the URL.
  let transcriptionNotice:
    | NonNullable<
        Parameters<MeetingSurfaces["update"]>[0][
          | "inactivityWarning"
          | "inactivityStop"
          | "offRecord"]
      >
    | undefined;
  let policyResponse: ((accepted: boolean) => void) | undefined;
  let replacedInactivityStop: Parameters<MeetingSurfaces["update"]>[0]["inactivityStop"];
  let appFocused = false;
  let noticeJoinApp: string | undefined;
  let noticeAppIcon: string | undefined;
  // The notice's primary action opens the meeting link and then starts the note, which is what the
  // original does in its `click` case (main index.js 162786-162800): openExternal(joinURI) then
  // newDocument. Ours started the note and never opened the meeting.
  let noticeJoinUrl: string | undefined;
  // The detected (mic-app) trigger, canonicalised to a notification application id, so the notice can
  // offer `Turn off notifications for <app>` the way the original does.
  let noticeDetectedApp: string | undefined;
  let noticeMenuOpen = false;
  let offerTitle = "";
  let offerHovered = false;
  let offerRemaining = OFFER_DURATION_MS;
  let offerAutoStart = false;
  let offerRunStarted: number | undefined;
  function joinHost(url: string): string {
    try {
      return new URL(url).host;
    } catch {
      return "unparseable link";
    }
  }
  function launchAndTakeNotesLabel(joinApp?: string): string {
    return `Join ${joinApp ?? "Meeting"}`;
  }
  function noticeLinks(): [string, string][] {
    return [
      ["start", noticeJoinUrl ? launchAndTakeNotesLabel(noticeJoinApp) : "Take notes"],
      ["dismiss", offerAutoStart ? "Cancel" : "Dismiss notification"],
    ];
  }
  function compactOfferLinks(): [string, string][] {
    return [
      ["start", noticeJoinUrl ? launchAndTakeNotesLabel(noticeJoinApp) : "Take notes"],
      ["dismiss", offerAutoStart ? "Cancel" : "Not now"],
    ];
  }
  function armOfferExpiry() {
    if (
      !recordingOffer ||
      launchPending === noticeToken ||
      noticeCalendar !== false ||
      offerHovered ||
      noticeMenuOpen ||
      noticeExpiry
    )
      return;
    const token = noticeToken;
    offerRunStarted = Date.now();
    noticeExpiry = setTimeout(
      () => {
        noticeExpiry = undefined;
        if (!current() || token !== noticeToken) return;
        const kind = compactOffer ? "offer" : "notice";
        const capability = active.get(kind);
        if (
          offerAutoStart &&
          Date.now() < (presentedOffer?.expiresAt ?? Infinity) &&
          canAutoStart() &&
          !startBlocked() &&
          capability?.actions.has("start")
        ) {
          dispatchSurfaceAction(kind, capability, "start", true);
        } else closeOffer("expired");
      },
      Math.min(offerRemaining, (presentedOffer?.expiresAt ?? Infinity) - offerRunStarted),
    );
    noticeExpiry.unref();
  }
  function closeOffer(reason: "dismissed" | "expired" | "muted") {
    const offer = recordingOffer ? presentedOffer?.notice : undefined;
    const wasOffer = recordingOffer;
    hide("notice");
    if (wasOffer) options.actions.offerClosed?.(reason, offer);
    if (wasOffer && lastState?.offRecord?.kind === "paused") void update(lastState).catch(() => {});
  }
  function hoverOffer(hovered: boolean) {
    if (offerHovered === hovered) return;
    offerHovered = hovered;
    if (hovered) pauseOfferExpiry();
    else armOfferExpiry();
  }
  function pauseOfferExpiry() {
    if (noticeExpiry) clearTimeout(noticeExpiry);
    noticeExpiry = undefined;
    if (offerRunStarted !== undefined)
      offerRemaining = Math.max(0, offerRemaining - (Date.now() - offerRunStarted));
    offerRunStarted = undefined;
  }
  // One watch per surface: the notice and the recording dock can both be visible, so
  // they cannot share a single interval.
  const pointerTimers = new Map<Kind, ReturnType<typeof setInterval>>();
  let hoverClose: ReturnType<typeof setTimeout> | undefined;
  const surfaceBounds = new Map<Kind, { x: number; y: number; width: number; height: number }>();
  const clearHoverClose = () => {
    if (hoverClose) clearTimeout(hoverClose);
    hoverClose = undefined;
  };
  function stopPointerWatch(kind?: Kind) {
    for (const [key, timer] of pointerTimers) {
      if (kind && key !== kind) continue;
      clearInterval(timer);
      pointerTimers.delete(key);
    }
  }
  function clearNativeNotice() {
    openFinishedNote = undefined;
    finishNoticePaint?.();
    finishNoticePaint = undefined;
    const respond = policyResponse;
    policyResponse = undefined;
    respond?.(false);
    if (consentTimer) clearTimeout(consentTimer);
    consentTimer = undefined;
    stopConsentAnimation();
    offerConsent = false;
    compactOffer = false;
    consentReady = false;
    stopPointerWatch("offer");
    versions.set("offer", (versions.get("offer") ?? 0) + 1);
    active.delete("offer");
    const offer = windows.get("offer");
    if (offer && !offer.isDestroyed() && windowRoles.get(offer) === "offer") offer.hide();
    offerHovered = false;
    offerRemaining = OFFER_DURATION_MS;
    offerAutoStart = false;
    offerRunStarted = undefined;
    if (noticeExpiry) clearTimeout(noticeExpiry);
    noticeExpiry = undefined;
    if (noticePhaseTimer) clearTimeout(noticePhaseTimer);
    noticePhaseTimer = undefined;
    noticeToken++;
    launchPending = undefined;
    recordingOffer = false;
    presentedOffer = undefined;
    transcriptionNotice = undefined;
    noticeBody = undefined;
    noticeCalendar = undefined;
    noticeAppIcon = undefined;
    noticeJoinApp = undefined;
    noticeJoinUrl = undefined;
    noticeDetectedApp = undefined;
    noticeMenuOpen = false;
    stopPointerWatch("notice");
  }
  function muteEntry(): { id: string; label: string } | undefined {
    const app = notificationApplicationLabel(noticeDetectedApp);
    if (app && options.actions.silenceDetectedApp)
      return { id: "mute", label: `Turn off notifications for ${app}` };
  }
  function noticeMenuEntries(): SurfaceMenuEntry[] {
    const entries: SurfaceMenuEntry[] = [];
    if (noticeJoinUrl) entries.push({ id: "join", label: "Join Meeting" });
    entries.push({ id: "open", label: `Open ${options.appName ?? "Meeting Notes"}` });
    entries.push({ separator: true });
    const mute = muteEntry();
    if (mute) entries.push(mute);
    entries.push({ id: "settings", label: "Change Notification Settings" });
    return entries;
  }
  const noticeMenuActionIds = () =>
    noticeMenuEntries().flatMap((entry) => ("id" in entry ? [entry.id] : []));
  /**
   * Pressing Start has to answer in under 100 ms. Creating the note and starting capture are network and
   * session work that takes seconds, so the pill is drawn first and the real state arrives over it; a
   * failure rolls it back through `recordingStartFailed` and the notice comes back with the error.
   */
  function showStartingDock() {
    if (!current()) return;
    optimisticRecording = true;
    if (optimisticTimer) clearTimeout(optimisticTimer);
    optimisticTimer = setTimeout(() => {
      optimisticTimer = undefined;
      if (!optimisticRecording) return;
      optimisticRecording = false;
      options.log?.("widget: a start that never reported back is not shown as recording");
      if (lastState) void update(lastState).catch(() => {});
    }, 15_000);
    optimisticTimer.unref();
    void render("dock", "Starting…", [["notes", "Open note"]]).catch(() => {});
  }
  function clearOptimisticRecording() {
    optimisticRecording = false;
    if (optimisticTimer) clearTimeout(optimisticTimer);
    optimisticTimer = undefined;
  }
  const startBlocked = () =>
    !!(
      pendingFinish ||
      optimisticRecording ||
      (options.captureBusy ? options.captureBusy(presentedOffer?.notice) : lastState?.recording)
    );
  function offerForAcceptance() {
    const offer = presentedOffer;
    if (!recordingOffer || !offer) return;
    const now = Date.now();
    if (compactOffer && !offerAutoStart) {
      offer.expiresAt = Math.min(
        offer.expiresAt ?? Infinity,
        (offerRunStarted ?? now) + offerRemaining,
      );
    }
    if (offer.expiresAt !== undefined && offer.expiresAt <= now) {
      closeOffer("expired");
      return;
    }
    return offer;
  }
  const canAutoStart = () =>
    !!(
      offerAutoStart &&
      presentedOffer?.notice &&
      options.canAutoStartOffer?.(presentedOffer.notice)
    );

  function acceptRecording(automatic: boolean) {
    if (!current() || startBlocked() || (automatic && !canAutoStart())) return;
    const offer = offerForAcceptance();
    if (!offer) return;
    if (compactOffer) {
      if (noticeExpiry) clearTimeout(noticeExpiry);
      noticeExpiry = undefined;
      recordingOffer = false;
      offerConsent = true;
      consentReady = false;
      active.delete("offer");
      void render("offer", offerTitle, []).catch(() => {});
      const token = noticeToken;
      consentTimer = setTimeout(() => {
        consentTimer = undefined;
        if (!current() || token !== noticeToken) return;
        consentReady = true;
        if (lastState?.recording) {
          hide("notice");
          void update(lastState).catch(() => {});
        }
      }, 5000);
      consentTimer.unref();
    } else {
      hide("notice");
      showStartingDock();
    }
    void options.actions.startRecording(offer, automatic);
  }
  let noticePhase: "upcoming" | "started" | "ended" = "started";
  let noticeBody: string | undefined;
  let noticeCalendar: boolean | undefined;
  let presentedOffer: RecordingOffer | undefined;
  let pendingFinish = false;
  // The pill is drawn the moment Start is pressed, before the note and the capture exist.
  let optimisticRecording = false;
  let optimisticTimer: ReturnType<typeof setTimeout> | undefined;
  let expanded = false;
  let hoverSuppressed = false;
  let lastState: Parameters<MeetingSurfaces["update"]>[0] | undefined;
  let latestLevels: MeetingAudioLevels | null = null;
  let silenceStarted: number | undefined;
  let levelsWatchdog: ReturnType<typeof setTimeout> | undefined;
  let quickActive = false,
    quickPending = false;
  const windows = new Map<Kind, SurfaceWindow>();
  const windowRoles = new WeakMap<SurfaceWindow, Kind>();
  // The document each window is showing, as `<kind>:<version>`. Set only by a successful load or in-place
  // patch, and cleared when the surface hides, so the next show starts from a fresh document (and its
  // entrance animation) while updates to a visible one keep the page alive.
  const shownDocument = new WeakMap<SurfaceWindow, string>();
  let widgetPosition: { x: number; y: number } | undefined;
  let hasCustomPosition = false;
  let dragOrigin: { x: number; y: number } | undefined;
  let lastTranscriptKey: string | undefined;
  let transcriptWarmupTimer: ReturnType<typeof setTimeout> | undefined;
  const stopTranscriptWarmup = () => {
    if (transcriptWarmupTimer) clearTimeout(transcriptWarmupTimer);
    transcriptWarmupTimer = undefined;
  };
  const versions = new Map<Kind, number>();
  const pending = new Map<Kind, Promise<void>>();
  const active = new Map<
    Kind,
    {
      version: number;
      documentVersion: string;
      window: SurfaceWindow;
      actions: Set<string>;
      recordingId?: string;
    }
  >();
  const current = () => !disposed && options.isOwnerCurrent();
  const invoke = (fn: () => void) => () => {
    if (current()) fn();
    else revoke();
  };
  const actions: Record<string, () => void> = {
    "enable-speaker-tags": () => options.actions.enableSpeakerTags?.(),
    "dismiss-speaker-tags": () => options.actions.dismissSpeakerTags?.(),
    fresh: () => {
      hide("corner");
      options.actions.startFreshRecording();
    },
    stop: () => options.actions.stopRecording(),
    notes: () => options.actions.openNotes(),
    "open-finished-note": () => {
      const open = openFinishedNote;
      hide("notice");
      open?.();
    },
    settings: () => {
      closeOffer("dismissed");
      void options.actions.openNotificationSettings();
    },
    quick: () => options.actions.openQuickChat?.(),
    "policy-accept": () => answerPolicy(true),
    "policy-decline": () => answerPolicy(false),
    dismiss: () => closeOffer("dismissed"),
    menu: () => {
      void setNoticeMenu(!noticeMenuOpen).catch(() => {});
    },
    open: () => {
      const offer = offerForAcceptance();
      if (offer) void options.actions.openRecordingNotice(offer);
    },
    mute: () => {
      const app = noticeDetectedApp;
      if (!app) return;
      closeOffer("muted");
      options.log?.(`notice: turning off notifications for a detected app`);
      options.actions.silenceDetectedApp?.(app);
    },
    "inactivity-keep": () => options.actions.inactivityKeep?.(),
    "inactivity-stop": () => options.actions.inactivityStop?.(),
    "inactivity-resume": () => {
      if (transcriptionNotice && "minutes" in transcriptionNotice)
        void options.actions.inactivityResume?.(transcriptionNotice.id);
    },
    "inactivity-dismiss": () => {
      if (transcriptionNotice && "minutes" in transcriptionNotice)
        options.actions.inactivityDismiss?.(transcriptionNotice.id);
    },
    transcript: () => {
      expanded = !expanded;
      hoverSuppressed = !expanded;
      if (lastState) return update({ ...lastState });
    },
  };
  const offRecordActions = {
    "off-record-keep": "keep",
    "off-record-pause": "pause",
    "off-record-resume": "resume",
    "off-record-dismiss": "dismiss",
  } satisfies Record<string, OffRecordAction>;
  const blocksNotice = () =>
    !!policyResponse ||
    (!!transcriptionNotice &&
      ("autoStopAt" in transcriptionNotice ||
        ("kind" in transcriptionNotice && transcriptionNotice.kind === "prompt")));
  function dispatchSurfaceAction(
    kind: Kind,
    capability: NonNullable<ReturnType<typeof active.get>>,
    action: string,
    automatic = false,
  ) {
    const w = capability.window;
    if (versions.get(kind) !== capability.version || w.isDestroyed()) return;
    if (action === "off-record-request" && capability.recordingId) {
      options.actions.requestOffRecord?.(capability.recordingId);
      return;
    }
    if (
      transcriptionNotice &&
      "kind" in transcriptionNotice &&
      Object.hasOwn(offRecordActions, action)
    ) {
      options.actions.actOnOffRecord?.(
        offRecordActions[action as keyof typeof offRecordActions],
        transcriptionNotice.id,
      );
      return;
    }
    if (
      launchPending === noticeToken &&
      (action === "start" || action === "join" || action === "open")
    )
      return;
    if (action === "start") {
      if (startBlocked()) return;
      if (automatic) return acceptRecording(true);
    }
    if ((action === "start" || action === "join") && noticeJoinUrl && options.openJoinUrl) {
      const start = action === "start";
      const joinUrl = noticeJoinUrl;
      const open = options.openJoinUrl;
      const offer = presentedOffer?.notice;
      const token = noticeToken;
      launchPending = token;
      if (offerAutoStart) pauseOfferExpiry();
      const stillCurrent = () =>
        current() && !w.isDestroyed() && windowRoles.get(w) === kind && token === noticeToken;
      const settled = () => {
        if (launchPending !== token) return;
        launchPending = undefined;
        if (stillCurrent() && offerAutoStart) armOfferExpiry();
      };
      const failed = () => {
        settled();
        options.log?.("notice: meeting link launch failed");
      };
      const canLaunch = () => stillCurrent() && (!start || !startBlocked());
      const validate = async () => {
        if (offer) {
          if (options.authorizeOffer) await options.authorizeOffer(offer);
          else await offer.authorize();
        }
        if (!canLaunch()) throw new Error("Meeting notice expired");
      };
      const continueJoin = (alreadyInCall: boolean) => {
        if (!canLaunch()) {
          settled();
          return;
        }
        if (alreadyInCall) {
          options.log?.(
            `notice: ${joinHost(joinUrl)} is already in a call; starting the note without reopening it`,
          );
          acceptRecording(false);
          settled();
          return;
        }
        options.log?.(
          `notice: opening the meeting link${start ? "" : " from the menu"} (${joinHost(joinUrl)})`,
        );
        try {
          const launched = open(joinUrl, validate, canLaunch);
          if (launched) {
            void launched.then(() => {
              settled();
              if (!start) {
                if (stillCurrent()) closeOffer("dismissed");
                return;
              }
              if (stillCurrent()) {
                if (!startBlocked()) acceptRecording(false);
              } else {
                options.log?.(
                  "notice: the press did not start the note; the launch settled after the notice went away",
                );
              }
            }, failed);
          } else {
            settled();
            if (stillCurrent()) {
              if (start) acceptRecording(false);
              else closeOffer("dismissed");
            }
          }
        } catch {
          failed();
        }
      };
      const inCall = start ? options.meetingClientInCall : undefined;
      if (!inCall && !offer) {
        continueJoin(false);
        return;
      }
      void (async () => {
        const already = (await inCall?.(joinUrl).catch(() => false)) ?? false;
        try {
          await validate();
        } catch {
          settled();
          return;
        }
        continueJoin(already);
      })();
      return;
    }
    if (action === "start" && (kind === "notice" || kind === "offer") && !noticeJoinUrl)
      options.log?.(`${kind}: starting the note without a meeting link`);
    if (action === "start") acceptRecording(false);
    else if (Object.hasOwn(actions, action)) actions[action]!();
  }
  function hide(kind: Kind) {
    if (kind === "dock") options.log?.("widget: hiding the recording dock");
    if (kind === "notice") {
      clearNativeNotice();
      stopPointerWatch("notice");
    }
    if (kind === "dock" || kind === "offer") dragOrigin = undefined;
    if (kind === "dock") {
      stopTranscriptWarmup();
      clearHoverClose();
      stopDockMeter();
      stopLevelsWatchdog();
      stopPointerWatch("dock");
      hide("transcript");
    }
    if (kind === "quick") quickActive = false;
    if (kind === "corner") {
      cornerInside = false;
      cornerDisplay = undefined;
      clearCornerHide();
    }
    versions.set(kind, (versions.get(kind) ?? 0) + 1);
    active.delete(kind);
    const w = windows.get(kind);
    if (w && kind !== "transcript") shownDocument.delete(w);
    if (w && !w.isDestroyed() && windowRoles.get(w) === kind) w.hide();
  }
  function assignWindowRole(window: SurfaceWindow, kind: Kind) {
    const previous = windowRoles.get(window);
    if (previous && previous !== kind) {
      if (previous === "offer") stopConsentAnimation();
      versions.set(previous, (versions.get(previous) ?? 0) + 1);
      active.delete(previous);
      stopPointerWatch(previous);
    }
    windowRoles.set(window, kind);
    windows.set(kind, window);
  }
  function getWindow(kind: Kind): SurfaceWindow {
    const old =
      windows.get(kind) ??
      (kind === "dock" ? windows.get("offer") : kind === "offer" ? windows.get("dock") : undefined);
    if (old && !old.isDestroyed()) {
      assignWindowRole(old, kind);
      return old;
    }
    const [width, height] = dimensions[kind];
    const w = options.createWindow({
      ...meetingPanelOptions(options.platform),
      ...(kind === "dock" || kind === "offer" ? { movable: true } : {}),
      // The clickable cards take the first press: the compact call offer ("Take notes" / "Not now") is the
      // same kind of card as the notice, and without acceptFirstMouse the press that activates the app is
      // swallowed. The dock shares its window with the offer, and the option is fixed at creation.
      ...((kind === "notice" || kind === "offer" || kind === "dock") &&
      options.platform === "darwin"
        ? { acceptFirstMouse: true }
        : {}),
      width,
      height,
      show: false,
      frame: false,
      transparent: true,
      // A macOS window that cannot become key never receives the click at all: the panel has to be
      // focusable for its buttons to work on the first press. It is still shown with showInactive and
      // created as a non-activating panel, so appearing does not steal focus from the call app.
      focusable: meetingSurfaceFocusable(kind, options),
      resizable: false,
      skipTaskbar: true,
      alwaysOnTop: true,
      webPreferences: {
        devTools: false,
        nodeIntegration: false,
        contextIsolation: true,
        sandbox: true,
        webSecurity: true,
        focusOnNavigation: false,
      },
    });
    configureMeetingPanel(w, kind === "notice" ? "screen-saver" : "floating", options.platform);
    w.setFocusable(meetingSurfaceFocusable(kind, options));
    w.webContents.setWindowOpenHandler?.(() => ({ action: "deny" }));
    const initialKind = kind;
    w.webContents.on("will-navigate", (event, url) => {
      const kind = windowRoles.get(w) ?? initialKind;
      event.preventDefault();
      if (!current()) {
        revoke();
        return;
      }
      const capability = active.get(kind);
      if (!capability || capability.window !== w || capability.version !== versions.get(kind))
        return;
      const prefix = `meeting-action://${kind}/${capability.documentVersion}/`;
      if (!url.startsWith(prefix)) return;
      const target = url.slice(prefix.length);
      if (
        kind === "quick" &&
        quickActive &&
        options.actions.submitQuickChat &&
        /^chat\?prompt=[^&]*$/.test(target)
      ) {
        try {
          const raw = target.slice("chat?prompt=".length);
          const prompt = decodeURIComponent(raw.replace(/\+/g, " "));
          if (prompt.trim() && prompt.length <= 4000) {
            if (quickPending) return;
            quickPending = true;
            const version = versions.get("quick"),
              epoch = generation;
            void Promise.resolve()
              .then(() => {
                if (
                  !current() ||
                  !quickActive ||
                  versions.get("quick") !== version ||
                  generation !== epoch
                )
                  return;
                return options.actions.submitQuickChat!(prompt);
              })
              .then(
                () => {
                  quickPending = false;
                  if (
                    current() &&
                    quickActive &&
                    versions.get("quick") === version &&
                    generation === epoch
                  )
                    hide("quick");
                },
                () => {
                  quickPending = false;
                  if (
                    current() &&
                    quickActive &&
                    versions.get("quick") === version &&
                    generation === epoch
                  )
                    void render(
                      "quick",
                      "Quick Chat",
                      [["quick", "Open Quick Chat"]],
                      prompt,
                      true,
                    ).catch(() => {});
                },
              );
          }
        } catch {
          /* Invalid encoding is not an action. */
        }
        return;
      }
      // A nameless GET form may append an empty query. Only the offer uses these forms;
      // arbitrary query fields still fail the allowlist, as do stale document versions.
      const actionTarget = kind === "offer" && target.endsWith("?") ? target.slice(0, -1) : target;
      const match = /^([a-z]+(?:-[a-z]+)*)\/?$/.exec(actionTarget);
      const action = match?.[1];
      if (!action || !capability.actions.has(action)) return;
      dispatchSurfaceAction(kind, capability, action);
    });
    const onFloating = (
      event: "floating-drag" | "floating-hover",
      listener: (...args: unknown[]) => void,
    ) => {
      (
        w as SurfaceWindow & {
          on?(name: string, fn: (...args: unknown[]) => void): unknown;
        }
      ).on?.(event, listener);
    };
    onFloating("floating-hover", (inside) => {
      if (!current() || typeof inside !== "boolean") return;
      const role = windowRoles.get(w) ?? initialKind;
      if (!active.has(role) || w.isDestroyed()) return;
      if (role === "notice") {
        w.setIgnoreMouseEvents?.(false);
        if (offerAutoStart) hoverOffer(inside);
        return;
      }
      if (role === "offer") {
        hoverOffer(inside);
        return;
      }
      if (role === "dock" && inside) {
        clearHoverClose();
        if (
          !expanded &&
          !hoverSuppressed &&
          lastState &&
          (lastState.recording || lastState.pendingFinish)
        ) {
          expanded = true;
          options.log?.("widget: pointer is over the pill; opening the transcript");
          void renderTranscript(lastState).catch(() => {});
        }
      }
    });
    onFloating("floating-drag", (raw) => {
      if (!current() || !raw || typeof raw !== "object") return;
      const role = windowRoles.get(w) ?? initialKind;
      if ((role !== "dock" && role !== "offer") || !active.has(role) || w.isDestroyed()) return;
      const payload = raw as { phase?: unknown; dx?: unknown; dy?: unknown };
      if (
        (payload.phase !== "press" &&
          payload.phase !== "start" &&
          payload.phase !== "move" &&
          payload.phase !== "end") ||
        typeof payload.dx !== "number" ||
        !Number.isFinite(payload.dx) ||
        typeof payload.dy !== "number" ||
        !Number.isFinite(payload.dy)
      )
        return;
      if (payload.phase === "end") {
        dragOrigin = undefined;
        return;
      }
      const bounds = surfaceBounds.get(role);
      if (!bounds) return;
      if (payload.phase === "press" || !dragOrigin) {
        dragOrigin = { x: bounds.x, y: bounds.y };
      }
      if (payload.phase === "press") return;
      const widgetDisplay = options.widgetDisplay?.();
      const area = widgetDisplay?.workArea ?? options.workArea();
      const clampedX = Math.max(
        area.x,
        Math.min(dragOrigin.x + Math.round(payload.dx), area.x + area.width - bounds.width),
      );
      const clampedY = Math.max(
        area.y,
        Math.min(dragOrigin.y + Math.round(payload.dy), area.y + area.height - bounds.height),
      );
      widgetPosition = { x: clampedX, y: clampedY };
      hasCustomPosition = true;
      bounds.x = clampedX;
      bounds.y = clampedY;
      w.setBounds(bounds);
      if (role === "dock" && expanded) {
        const transcriptWin = windows.get("transcript");
        const transcriptBounds = surfaceBounds.get("transcript");
        if (
          transcriptWin &&
          !transcriptWin.isDestroyed() &&
          windowRoles.get(transcriptWin) === "transcript" &&
          transcriptBounds
        ) {
          positionSurface(
            "transcript",
            transcriptWin,
            transcriptBounds.width,
            transcriptBounds.height,
            transcriptBounds,
          );
        }
      }
    });
    assignWindowRole(w, kind);
    return w;
  }
  function positionSurface(
    kind: Kind,
    w: SurfaceWindow,
    width: number,
    height: number,
    retained?: { x: number; y: number; width: number; height: number },
  ) {
    const widgetDisplay =
      kind === "dock" || kind === "transcript" || kind === "offer"
        ? options.widgetDisplay?.()
        : undefined;
    const area = widgetDisplay?.workArea ?? options.workArea();
    const dock =
      (kind === "corner" ? cornerDisplay : widgetDisplay?.bounds) ??
      options.displayBounds?.() ??
      area;
    const clampBounds = hasCustomPosition ? area : dock;
    const widgetWidth = kind === "offer" ? width : dimensions.dock[0];
    const widgetHeight = kind === "offer" ? height : dimensions.dock[1];
    const pillX = Math.max(
      clampBounds.x,
      Math.min(
        widgetPosition?.x ?? dock.x + dock.width - widgetWidth,
        clampBounds.x + clampBounds.width - widgetWidth,
      ),
    );
    const pillY = Math.max(
      clampBounds.y,
      Math.min(
        widgetPosition?.y ?? dock.y + Math.round((dock.height - 37) * 0.7),
        clampBounds.y + clampBounds.height - widgetHeight,
      ),
    );
    const bounds = {
      x:
        kind === "transcript"
          ? pillX - width >= area.x + 8
            ? pillX - width + 4
            : Math.min(pillX + dimensions.dock[0] - 4, area.x + area.width - width - 8)
          : kind === "offer" || kind === "dock"
            ? pillX
            : kind === "quick"
              ? area.x + Math.round((area.width - width) / 2)
              : kind === "corner"
                ? dock.x
                : Math.max(area.x, area.x + area.width - width - (kind === "notice" ? 4 : 0)),
      y:
        kind === "transcript"
          ? Math.max(area.y, Math.min(pillY - 200, area.y + area.height - height))
          : kind === "notice"
            ? area.y + 4
            : kind === "corner"
              ? dock.y + dock.height - height
              : kind === "dock" || kind === "offer"
                ? Math.min(pillY, clampBounds.y + clampBounds.height - height)
                : kind === "quick"
                  ? area.y + area.height - Math.round(area.height * 0.05) - 80
                  : area.y + Math.max(0, Math.round((area.height - height) / 2)),
      width,
      height,
    };
    if (retained) Object.assign(retained, bounds);
    const positioned = retained ?? bounds;
    w.setBounds(positioned);
    if (kind === "dock" || kind === "offer") widgetPosition = { x: bounds.x, y: bounds.y };
    surfaceBounds.set(kind, positioned);
    return positioned;
  }
  function setAppFocused(focused: boolean) {
    if (appFocused === focused) return;
    appFocused = focused;
    if (focused) {
      options.log?.("widget: the main window took focus; hiding the recording widget");
      stopDockMeter();
      stopPointerWatch("dock");
      clearHoverClose();
      expanded = false;
      hoverSuppressed = false;
      hide("dock");
      return;
    }
    options.log?.("widget: the main window lost focus; the recording widget may return");
    if (lastState) void update(lastState).catch(() => {});
  }
  function refreshGeometry() {
    if (!current()) return;
    for (const kind of ["offer", "dock", "transcript"] as const) {
      const w = windows.get(kind);
      const bounds = surfaceBounds.get(kind);
      if (!active.has(kind) || !w || w.isDestroyed() || windowRoles.get(w) !== kind || !bounds)
        continue;
      positionSurface(kind, w, bounds.width, bounds.height, bounds);
    }
  }
  // Resizing must preserve the card's top edge.
  async function setNoticeMenu(open: boolean) {
    if (noticeMenuOpen === open) return;
    if (compactOffer) {
      if (!recordingOffer || !active.has("offer") || !muteEntry()) return;
      const token = noticeToken;
      if (open) pauseOfferExpiry();
      noticeMenuOpen = open;
      try {
        await render("offer", offerTitle, compactOfferLinks());
      } catch {
        if (token === noticeToken) closeOffer("dismissed");
        return;
      }
      if (token === noticeToken) armOfferExpiry();
      return;
    }
    const w = windows.get("notice");
    const version = versions.get("notice");
    const bounds = surfaceBounds.get("notice");
    if (
      !w ||
      w.isDestroyed() ||
      version === undefined ||
      windowRoles.get(w) !== "notice" ||
      !bounds ||
      !active.has("notice") ||
      !w.webContents.executeJavaScript
    )
      return;
    noticeMenuOpen = open;
    if (offerAutoStart && open) pauseOfferExpiry();
    const measured = await w.webContents.executeJavaScript(`(() => {
      if (document.body.dataset.meterVersion !== ${JSON.stringify(`notice:${version}`)}) return null;
      const stack = document.querySelector('.notice-stack');
      const card = document.querySelector('.notice-card');
      const menu = document.querySelector('.notice-menu');
      if (!stack || !card || !menu) return null;
      stack.dataset.menu = ${JSON.stringify(open ? "open" : "closed")};
      const toggle = document.querySelector('.notice-toggle button');
      if (toggle) toggle.setAttribute('aria-expanded', ${JSON.stringify(open ? "true" : "false")});
      return { card: card.offsetHeight, menu: ${open ? "menu.offsetHeight" : "0"} };
    })()`);
    if (!current() || versions.get("notice") !== version || w.isDestroyed()) return;
    if (!measured || typeof measured !== "object") return;
    const value = measured as { card?: unknown; menu?: unknown };
    if (typeof value.card !== "number" || !Number.isFinite(value.card) || value.card <= 0) return;
    if (typeof value.menu !== "number" || !Number.isFinite(value.menu) || value.menu < 0) return;
    bounds.height = Math.min(
      Math.max(1, options.workArea().height - 4),
      Math.ceil(value.card + (open ? value.menu + 6 : 0)) + 24,
    );
    w.setBounds(bounds);
    if (open) watchNoticeMenu(bounds);
    else {
      stopPointerWatch("notice");
      if (offerAutoStart) armOfferExpiry();
    }
  }
  /** A click anywhere else dismisses the menu; the notice window is what sees that click. */
  function watchNoticeMenu(bounds: { x: number; y: number; width: number; height: number }) {
    stopPointerWatch("notice");
    if (!options.cursorPoint || options.backgroundProof) return;
    const version = versions.get("notice");
    const timer = setInterval(() => {
      if (!current() || !noticeMenuOpen || versions.get("notice") !== version) {
        stopPointerWatch("notice");
        return;
      }
      const point = options.cursorPoint!();
      if (
        point.x >= bounds.x &&
        point.x < bounds.x + bounds.width &&
        point.y >= bounds.y &&
        point.y < bounds.y + bounds.height
      )
        return;
      stopPointerWatch("notice");
      void setNoticeMenu(false).catch(() => {});
    }, 100);
    timer.unref();
    pointerTimers.set("notice", timer);
  }
  function render(
    kind: Kind,
    title: string,
    links: [string, string][],
    prompt = "",
    failed = false,
  ): Promise<void> {
    if (!current()) {
      revoke();
      return Promise.resolve();
    }
    if (kind === "offer") stopConsentAnimation();
    const previousVersion = versions.get(kind);
    const version = (previousVersion ?? 0) + 1;
    versions.set(kind, version);
    const epoch = generation;
    const task = (pending.get(kind) ?? Promise.resolve())
      .catch(() => {})
      .then(async () => {
        if (!current()) {
          revoke();
          return;
        }
        if (epoch !== generation || versions.get(kind) !== version) return;
        // A fresh document always draws the menu closed, at card height.
        if (kind === "notice") noticeMenuOpen = false;
        const w = getWindow(kind);
        const completion = kind === "notice" && !!openFinishedNote;
        const recordingId = kind === "dock" ? lastState?.offRecordRecordingId : undefined;
        const [width, height] =
          kind === "offer" && noticeMenuOpen
            ? [147, 252]
            : kind === "offer" && !title.trim()
              ? [123, 152]
              : kind === "notice" && policyResponse
                ? [404, 245]
                : dimensions[kind];
        const mute = kind === "offer" && recordingOffer ? muteEntry() : undefined;
        const bounds = positionSurface(kind, w, width, height);
        if (kind === "notice") {
          stopPointerWatch("notice");
          w.setIgnoreMouseEvents?.(false);
        }
        const capability = {
          version,
          documentVersion: String(version),
          window: w,
          ...(recordingId ? { recordingId } : {}),
          actions: new Set(
            kind === "quick" && options.actions.submitQuickChat
              ? ["chat"]
              : kind === "notice" && !completion && !transcriptionNotice && !policyResponse
                ? [...links.map(([id]) => id), ...noticeMenuActionIds(), "menu"]
                : [
                    ...links.map(([id]) => id),
                    ...(mute ? ["menu", ...(noticeMenuOpen ? [mute.id] : [])] : []),
                  ],
          ),
        };
        active.set(kind, capability);
        const transcriptKey =
          kind === "transcript"
            ? JSON.stringify([
                pendingFinish,
                pendingFinish ? (lastState?.liveNote?.title ?? "") : "",
                lastState?.liveNote?.phase ?? "",
                lastState?.liveNote?.segments ?? [],
                lastState?.speakerTagsPermissionNeeded,
              ])
            : undefined;
        let transcriptLoadedFresh = false;
        try {
          let updatedConsent = false;
          if (
            kind === "offer" &&
            offerConsent &&
            previousVersion !== undefined &&
            w.webContents.executeJavaScript
          ) {
            const script = `(() => {
              if (document.body.dataset.meterVersion !== ${JSON.stringify(`offer:${previousVersion}`)}) return false;
              const consentCard = document.querySelector('.offer-card');
              const details = document.querySelector('.offer-details');
              const consent = document.querySelector('.offer-consent');
              if (!consentCard || !details || !consent) return false;
              details.inert = true;
              details.setAttribute('aria-hidden', 'true');
              consent.inert = false;
              consent.setAttribute('aria-hidden', 'false');
              document.body.dataset.meterVersion = ${JSON.stringify(`offer:${version}`)};
              consentCard.classList.add('consenting');
              return true;
            })()`;
            updatedConsent = (await w.webContents.executeJavaScript(script)) === true;
            if (!current()) {
              revoke();
              return;
            }
            if (
              epoch !== generation ||
              versions.get(kind) !== version ||
              windowRoles.get(w) !== kind ||
              w.isDestroyed()
            )
              return;
          }
          if (!updatedConsent) {
            const shown = shownDocument.get(w);
            if (
              kind === "transcript" &&
              shown?.startsWith("transcript:") &&
              lastTranscriptKey !== undefined &&
              lastTranscriptKey === transcriptKey
            ) {
              capability.documentVersion = shown.slice("transcript:".length);
            } else {
              const surfaceProps = {
                kind,
                title,
                links,
                canSubmit: !!options.actions.submitQuickChat,
                prompt,
                failed,
                version,
                liveNote: lastState?.liveNote,
                expanded: kind === "transcript",
                recording: !!lastState?.recording,
                starting: kind === "dock" && (optimisticRecording || lastState?.starting),
                stopping: lastState?.stopping,
                pendingFinish,
                transcriptionWarning: lastState?.transcriptionWarning,
                offerConsent,
                offerAutoStart:
                  offerAutoStart && recordingOffer && (kind === "notice" || kind === "offer"),
                offerElapsedMs: AUTO_START_EASE_OUT_98_PERCENT_MS - offerRemaining,
                offerStartDisabled: startBlocked(),
                noticePhase,
                noticeBody,
                transcriptionNotice:
                  completion || (kind === "notice" && !!(transcriptionNotice || policyResponse)),
                completionNotice: completion,
                policyNotice: kind === "notice" && !!policyResponse,
                noticeCalendar,
                noticeAppIcon,
                noticeCanJoin: !!noticeJoinUrl,
                noticeMenu: kind === "notice" ? noticeMenuEntries() : mute ? [mute] : undefined,
                noticeMenuOpen: kind === "notice" || kind === "offer" ? noticeMenuOpen : undefined,
              };
              // The recording pill and its transcript panel are long-lived: patch the page that is already
              // up so hover, scroll and running transitions survive a state change. Anything else, or a page
              // that is not the one this host last drew, gets a fresh document.
              let patched = false;
              if (
                (kind === "dock" || kind === "transcript") &&
                shown?.startsWith(`${kind}:`) &&
                w.webContents.executeJavaScript
              ) {
                patched =
                  (await w.webContents.executeJavaScript(
                    surfaceMorphScript(
                      shown,
                      renderMeetingSurfaceBody(surfaceProps),
                      kind === "transcript" && !pendingFinish,
                    ),
                  )) === true;
                if (!current()) {
                  revoke();
                  return;
                }
                if (
                  epoch !== generation ||
                  versions.get(kind) !== version ||
                  windowRoles.get(w) !== kind ||
                  w.isDestroyed()
                )
                  return;
              }
              if (!patched) {
                const paint = completion && w.once ? Promise.withResolvers<void>() : undefined;
                if (paint) {
                  finishNoticePaint = paint.resolve;
                  w.once?.("ready-to-show", paint.resolve);
                }
                await w.loadURL(
                  `data:text/html;charset=utf-8,${encodeURIComponent(renderMeetingSurface(surfaceProps))}`,
                );
                if (paint) {
                  await paint.promise;
                  if (finishNoticePaint === paint.resolve) finishNoticePaint = undefined;
                  if (!openFinishedNote || versions.get(kind) !== version || !current()) return;
                }
                transcriptLoadedFresh = kind === "transcript";
              }
              shownDocument.set(w, `${kind}:${version}`);
              if (kind === "transcript") lastTranscriptKey = transcriptKey;
            }
          }
        } catch (error) {
          if (
            !current() ||
            epoch !== generation ||
            versions.get(kind) !== version ||
            w.isDestroyed()
          )
            return;
          throw error;
        }
        if (!current()) {
          revoke();
          return;
        }
        if (epoch !== generation || versions.get(kind) !== version || w.isDestroyed()) return;
        if (
          kind === "transcript" &&
          transcriptLoadedFresh &&
          !pendingFinish &&
          w.webContents.executeJavaScript
        ) {
          await w.webContents.executeJavaScript(
            "(()=>{const e=document.querySelector('.bubble-viewport');if(e)e.scrollTop=e.scrollHeight})()",
          );
          if (!current()) {
            revoke();
            return;
          }
          if (epoch !== generation || versions.get(kind) !== version || w.isDestroyed()) return;
        }
        const pointerCard =
          kind === "offer"
            ? ".offer-card"
            : kind === "dock"
              ? ".recording-pill,.recording-panel"
              : kind === "notice" && offerAutoStart
                ? ".notice-card"
                : undefined;
        if (pointerCard && w.webContents.executeJavaScript) {
          // The preload reports card transitions and drag gestures immediately; cursor sampling
          // remains responsible for initial placement and product hover timers.
          await w.webContents.executeJavaScript(`(() => {
            const native = globalThis.window?.desktopBridge?.native;
            const report = native?.reportFloatingHover;
            const reportDrag = ${kind === "notice" ? "undefined" : "native?.reportFloatingDrag"};
            const expected = ${JSON.stringify(`${kind}:${version}`)};
            if (typeof report !== 'function' || document.body.dataset.meterVersion !== expected) return false;
            const card = document.querySelector(${JSON.stringify(pointerCard)});
            if (!card) return false;
            if (card.__meetingDragActive) {
              card.__meetingExpectedVersion = expected;
              return true;
            }
            card.__meetingPointerCleanup?.();
            card.__meetingExpectedVersion = expected;
            card.__meetingDragActive = false;
            const current = () => card.isConnected && document.body.dataset.meterVersion === card.__meetingExpectedVersion;
            const enter = () => { if (current() && !card.__meetingDragActive) report(true); };
            const leave = () => { if (current() && !card.__meetingDragActive) report(false); };
            let didDrag = false;
            let suppressClickUntil = 0;
            let dragCleanup = null;
            const onDragStart = (e) => {
              if (typeof reportDrag === 'function') e.preventDefault();
            };
            const onPointerDown = (e) => {
              if (!current() || e.button !== 0 || typeof reportDrag !== 'function') return;
              const targetElement = typeof Element === 'function' && e.target instanceof Element ? e.target : null;
              if (targetElement && targetElement.closest('input,textarea,select')) return;
              const startX = e.screenX, startY = e.screenY;
              const pointerId = e.pointerId;
              const captureTarget = targetElement ? (targetElement.closest?.('a,button') ?? card) : card;
              let dragging = false;
              dragCleanup?.();
              card.__meetingDragActive = true;
              reportDrag({ phase: 'press', dx: 0, dy: 0 });
              didDrag = false;
              try { captureTarget.setPointerCapture?.(pointerId); } catch {}
              const onMove = (me) => {
                if (me.pointerId !== undefined && me.pointerId !== pointerId) return;
                if (!current()) return finishDrag(false);
                const dx = Math.round(me.screenX - startX), dy = Math.round(me.screenY - startY);
                if (!dragging) {
                  if (dx * dx + dy * dy <= 9) return;
                  dragging = true;
                  didDrag = true;
                  reportDrag({ phase: 'start', dx, dy });
                } else {
                  reportDrag({ phase: 'move', dx, dy });
                }
              };
              const finishDrag = (end) => {
                window.removeEventListener('pointermove', onMove, true);
                window.removeEventListener('pointerup', onUp, true);
                window.removeEventListener('pointercancel', onCancel, true);
                window.removeEventListener('lostpointercapture', onCancel, true);
                try {
                  if (captureTarget.hasPointerCapture?.(pointerId))
                    captureTarget.releasePointerCapture?.(pointerId);
                } catch {}
                card.__meetingDragActive = false;
                dragCleanup = null;
                if (end && dragging) suppressClickUntil = Date.now() + 250;
                reportDrag({ phase: 'end', dx: 0, dy: 0 });
                if (current()) report(card.matches(':hover'));
              };
              const onUp = (ue) => {
                if (ue.pointerId !== undefined && ue.pointerId !== pointerId) return;
                onMove(ue);
                if (dragCleanup) finishDrag(true);
              };
              const onCancel = (event) => {
                if (event.pointerId === pointerId) finishDrag(true);
              };
              dragCleanup = () => finishDrag(false);
              window.addEventListener('pointermove', onMove, true);
              window.addEventListener('pointerup', onUp, true);
              window.addEventListener('pointercancel', onCancel, true);
              window.addEventListener('lostpointercapture', onCancel, true);
            };
            const onClickCapture = (e) => {
              if (didDrag || Date.now() < suppressClickUntil) {
                didDrag = false;
                suppressClickUntil = 0;
                e.preventDefault();
                e.stopPropagation();
              }
            };
            const cleanup = () => {
              dragCleanup?.();
              card.removeEventListener('pointerenter', enter);
              card.removeEventListener('pointerleave', leave);
              if (typeof reportDrag === 'function') {
                card.removeEventListener('dragstart', onDragStart);
                card.removeEventListener('pointerdown', onPointerDown);
                card.removeEventListener('click', onClickCapture, true);
              }
              window.removeEventListener('pagehide', hide);
              delete card.__meetingPointerCleanup;
              delete card.__meetingDragActive;
              delete card.__meetingExpectedVersion;
            };
            const hide = () => { leave(); cleanup(); };
            card.addEventListener('pointerenter', enter);
            card.addEventListener('pointerleave', leave);
            if (typeof reportDrag === 'function') {
              card.addEventListener('dragstart', onDragStart);
              card.addEventListener('pointerdown', onPointerDown);
              card.addEventListener('click', onClickCapture, true);
            }
            window.addEventListener('pagehide', hide);
            card.__meetingPointerCleanup = cleanup;
            report(card.matches(':hover'));
            return true;
          })()`);
          if (!current()) {
            revoke();
            return;
          }
          if (
            epoch !== generation ||
            versions.get(kind) !== version ||
            windowRoles.get(w) !== kind ||
            w.isDestroyed()
          )
            return;
        }
        if (kind === "notice" && w.webContents.executeJavaScript) {
          // Measure the card for its small window, independently of its entrance transform.
          // The visible notice accepts input without waiting for a cursor sample.
          const value = await w.webContents.executeJavaScript(
            "(()=>{const e=document.querySelector('.notice-card');return e?{x:e.offsetLeft,y:e.offsetTop,width:e.offsetWidth,height:e.offsetHeight}:null})()",
          );
          if (!current()) {
            revoke();
            return;
          }
          if (epoch !== generation || versions.get(kind) !== version || w.isDestroyed()) return;
          if (!value || typeof value !== "object")
            throw new Error("Meeting notice bounds unavailable");
          const rect = value as { x: number; y: number; width: number; height: number };
          if (
            ![rect.x, rect.y, rect.width, rect.height].every(Number.isFinite) ||
            rect.width <= 0 ||
            rect.height <= 0
          )
            throw new Error("Invalid meeting notice bounds");
          bounds.height = Math.min(
            Math.max(1, options.workArea().height - 4),
            Math.ceil(rect.height) + 24,
          );
          w.setBounds(bounds);
        }
        if (kind === "offer" && options.cursorPoint && w.webContents.executeJavaScript) {
          stopPointerWatch("offer");
          const shape = await w.webContents.executeJavaScript(
            "(()=>{const e=document.querySelector('.offer-card');return e?{x:e.offsetLeft,y:e.offsetTop,width:e.offsetWidth,height:e.offsetHeight}:null})()",
          );
          if (!current()) {
            revoke();
            return;
          }
          if (epoch !== generation || versions.get(kind) !== version || w.isDestroyed()) return;
          if (!shape || typeof shape !== "object")
            throw new Error("Meeting offer bounds unavailable");
          const rect = shape as { x: number; y: number; width: number; height: number };
          if (
            ![rect.x, rect.y, rect.width, rect.height].every(Number.isFinite) ||
            rect.width <= 0 ||
            rect.height <= 0
          )
            throw new Error("Invalid meeting offer bounds");
          const sample = () => {
            if (!current()) {
              revoke();
              return;
            }
            if (versions.get(kind) !== version || w.isDestroyed()) {
              stopPointerWatch("offer");
              return;
            }
            const point = options.cursorPoint!();
            const inside =
              point.x >= bounds.x + rect.x &&
              point.x < bounds.x + rect.x + rect.width &&
              point.y >= bounds.y + rect.y &&
              point.y < bounds.y + rect.y + rect.height;
            w.setIgnoreMouseEvents?.(!inside, { forward: true });
            hoverOffer(inside);
          };
          sample();
          if (!options.backgroundProof) {
            const timer = setInterval(sample, 50);
            timer.unref();
            pointerTimers.set("offer", timer);
          }
        }
        if (kind === "dock" && options.cursorPoint && w.webContents.executeJavaScript) {
          stopPointerWatch("dock");
          w.setIgnoreMouseEvents?.(true, { forward: true });
          const shape = await w.webContents.executeJavaScript(
            "(()=>{const e=document.querySelector('.recording-pill,.recording-panel');const r=e&&e.getBoundingClientRect();return r?{x:r.x,y:r.y,width:r.width,height:r.height}:null})()",
          );
          if (!current()) {
            revoke();
            return;
          }
          if (epoch !== generation || versions.get(kind) !== version || w.isDestroyed()) return;
          if (shape && typeof shape === "object") {
            const rect = shape as { x: number; y: number; width: number; height: number };
            let ignored: boolean | undefined = true;
            const sample = () => {
              if (!current()) {
                revoke();
                return;
              }
              if (versions.get(kind) !== version || w.isDestroyed()) {
                stopPointerWatch("dock");
                return;
              }
              if (dragOrigin) {
                ignored = undefined;
                return;
              }
              const point = options.cursorPoint!();
              const x = point.x - bounds.x,
                y = point.y - bounds.y;
              const next = !(
                x >= rect.x &&
                x < rect.x + rect.width &&
                y >= rect.y &&
                y < rect.y + rect.height
              );
              if (next !== ignored) {
                ignored = next;
                w.setIgnoreMouseEvents?.(next, { forward: true });
              }
              const panel = expanded ? surfaceBounds.get("transcript") : undefined;
              const overPanel =
                panel &&
                point.x >= panel.x &&
                point.x < panel.x + panel.width &&
                point.y >= panel.y &&
                point.y < panel.y + panel.height;
              if (next && !overPanel) hoverSuppressed = false;
              if (!next || overPanel) {
                clearHoverClose();
                if (
                  !expanded &&
                  !hoverSuppressed &&
                  lastState &&
                  (lastState.recording || lastState.pendingFinish)
                ) {
                  expanded = true;
                  // One line per decision, so a hover that never opens the panel says which gate stopped it.
                  options.log?.("widget: pointer is over the pill; opening the transcript");
                  void renderTranscript(lastState).catch(() => {});
                }
              } else if (expanded && !hoverClose) {
                hoverClose = setTimeout(() => {
                  hoverClose = undefined;
                  if (!current() || !lastState) return;
                  expanded = false;
                  hide("transcript");
                }, 100);
                hoverClose.unref();
              }
            };
            sample();
            if (!options.backgroundProof) {
              const timer = setInterval(sample, 50);
              timer.unref();
              pointerTimers.set("dock", timer);
            }
          }
        }
        if (
          options.backgroundProof ||
          (appFocused && (kind === "dock" || kind === "transcript")) ||
          (kind === "transcript" && !expanded)
        )
          w.hide();
        else w.showInactive();
        if (kind === "dock" && latestLevels) setAudioLevels(latestLevels);
        else if (kind === "dock" && w.webContents.executeJavaScript) startDockMeter(w, version);
        if (
          kind === "offer" &&
          offerConsent &&
          !options.backgroundProof &&
          w.webContents.executeJavaScript
        ) {
          stopConsentAnimation();
          const animate = () => {
            if (
              !current() ||
              !offerConsent ||
              versions.get("offer") !== version ||
              windowRoles.get(w) !== "offer" ||
              w.isDestroyed()
            ) {
              stopConsentAnimation();
              return;
            }
            const gain = 0.3 + Math.random() * 0.5;
            const offsets = [2, 1, 2].map((divisor) =>
              Math.round(
                10 -
                  Math.min(
                    Math.floor((7 * gain) / ((Math.random() * 0.4 + 0.6) * divisor)) + 1.5,
                    7,
                  ),
              ),
            );
            const script = `(() => { if (document.body.dataset.meterVersion !== ${JSON.stringify(`offer:${version}`)}) return; const offsets = ${JSON.stringify(offsets)}; document.querySelectorAll('[data-consent-bar]').forEach((bar, i) => { bar.style.transform = 'translateY(' + offsets[i % 3] + 'px)'; }); })()`;
            try {
              void w.webContents.executeJavaScript!(script).catch(() => {});
            } catch {
              /* The renderer may have closed. */
            }
          };
          animate();
          consentAnimation = setInterval(animate, 200);
          consentAnimation.unref();
        }
      });
    pending.set(kind, task);
    return task;
  }
  // Meter offsets are the source's own: three bars, dividers [2,1,2], `10 - min(floor(7*gain/amp)+1.5, 7)`
  // (nub chunk 455-468 Ut/Wt), applied with a 300 ms transform transition.
  function meterOffsets(gain: number) {
    /* The source wraps this in Math.round (nub chunk 455-468); the unrounded value keeps the
       already-shipped 8.5 px silence minimum, a half-pixel the meter cannot show. */
    return [2, 1, 2].map(
      (divisor) =>
        10 - Math.min(Math.floor((7 * gain) / ((Math.random() * 0.4 + 0.6) * divisor)) + 1.5, 7),
    );
  }
  function writeMeter(w: SurfaceWindow, version: number, offsets: number[], color?: string) {
    if (!w.webContents.executeJavaScript) return;
    const script = `(() => { if (document.body.dataset.meterVersion !== ${JSON.stringify(`dock:${version}`)}) return; const bars = document.querySelectorAll('.recording-pill [data-meter-bar]'); const offsets = ${JSON.stringify(offsets)}; bars.forEach((bar, i) => { bar.style.transform = 'translateY(' + offsets[i % 3] + 'px)';${color ? ` bar.style.backgroundColor = ${JSON.stringify(color)};` : ""} }); })()`;
    try {
      void w.webContents.executeJavaScript(script).catch(() => {});
    } catch {
      /* A closed renderer cannot consume a level. */
    }
  }
  function startDockMeter(w: SurfaceWindow, version: number) {
    stopDockMeter();
    if (
      !lastState?.recording ||
      lastState.stopping ||
      lastState.transcriptionWarning ||
      pendingFinish
    )
      return;
    const tick = () => {
      if (
        !current() ||
        !lastState?.recording ||
        pendingFinish ||
        versions.get("dock") !== version ||
        windowRoles.get(w) !== "dock" ||
        w.isDestroyed() ||
        latestLevels
      ) {
        stopDockMeter();
        return;
      }
      writeMeter(w, version, meterOffsets(0.3 + Math.random() * 0.5));
    };
    tick();
    dockMeterAnimation = setInterval(tick, 200);
    dockMeterAnimation.unref();
  }
  // A capture producer that stops reporting must not leave the pill frozen: the reference animates the meter
  // on its own whenever it has no gain to draw (nub 470-495).
  const LEVELS_STALE_MS = 1500;
  function stopLevelsWatchdog() {
    if (levelsWatchdog) clearTimeout(levelsWatchdog);
    levelsWatchdog = undefined;
  }
  function setAudioLevels(levels: MeetingAudioLevels | null) {
    if (!current()) return;
    latestLevels = levels;
    if (levels) stopDockMeter();
    stopLevelsWatchdog();
    if (levels) {
      levelsWatchdog = setTimeout(() => {
        levelsWatchdog = undefined;
        if (!current() || !lastState?.recording || pendingFinish) return;
        latestLevels = null;
        const staleDock = windows.get("dock");
        const staleVersion = versions.get("dock");
        if (!staleDock || staleDock.isDestroyed() || staleVersion === undefined) return;
        options.log?.("widget: no audio levels arrived; animating the meter on its own");
        startDockMeter(staleDock, staleVersion);
      }, LEVELS_STALE_MS);
      levelsWatchdog.unref();
    }
    const w = windows.get("dock");
    const version = versions.get("dock");
    if (
      !lastState?.recording ||
      pendingFinish ||
      !w ||
      w.isDestroyed() ||
      version === undefined ||
      !w.webContents.executeJavaScript
    )
      return;
    // A cleared level stream is not a silent one: while the recording is live the meter keeps breathing by
    // itself (nub 470-495) instead of freezing at rest, which is what a dead capture channel used to look like.
    if (!levels) {
      silenceStarted = undefined;
      options.log?.("widget: the level stream cleared; animating the meter on its own");
      startDockMeter(w, version);
      return;
    }
    const gain = Math.max(
      levels.microphoneMuted === true ? 0 : levels.microphone,
      levels.systemEnabled && levels.systemMuted !== true ? levels.system : 0,
    );
    if (gain === 0) silenceStarted ??= Date.now();
    else silenceStarted = undefined;
    const red = silenceStarted !== undefined && Date.now() - silenceStarted > 3000;
    writeMeter(w, version, meterOffsets(gain), red ? "#BD4A30" : "#74bd00");
  }
  function revoke() {
    if (disposed) return;
    dragOrigin = undefined;
    clearOptimisticRecording();
    clearCornerHide();
    stopTranscriptWarmup();
    options.log?.("widget: revoking every surface");
    clearHoverClose();
    stopDockMeter();
    stopLevelsWatchdog();
    disposed = true;
    latestLevels = null;
    silenceStarted = undefined;
    stopPointerWatch();
    clearNativeNotice();
    generation++;
    active.clear();
    for (const w of windows.values())
      if (!w.isDestroyed()) {
        w.hide();
        w.destroy();
      }
    options.tray.destroy();
  }
  function refreshOfferStart() {
    const kind = compactOffer ? "offer" : "notice";
    const capability = active.get(kind);
    if (!recordingOffer || !capability || capability.window.isDestroyed()) return;
    const disabled = startBlocked();
    void capability.window.webContents
      .executeJavaScript?.(`(() => {
      if (document.body.dataset.meterVersion !== ${JSON.stringify(`${kind}:${capability.version}`)}) return;
      for (const control of document.querySelectorAll('[data-offer-start]')) {
        if (control instanceof HTMLButtonElement) control.disabled = ${disabled};
        if (control instanceof HTMLAnchorElement) {
          if (${disabled}) {
            control.removeAttribute('href');
            control.setAttribute('aria-disabled', 'true');
          } else {
            control.href = control.dataset.offerStart;
            control.removeAttribute('aria-disabled');
          }
        }
      }
    })()`)
      .catch(() => {});
  }
  async function update(state: Parameters<MeetingSurfaces["update"]>[0]) {
    const wasBlocked = startBlocked();
    lastState = state;
    // A real recording state replaces the start feedback; anything else keeps it until it either reports
    // back or times out, so the press never flickers.
    if (state.recording) clearOptimisticRecording();
    if (wasBlocked !== startBlocked()) refreshOfferStart();
    if (cornerBusy() && (cornerInside || active.has("corner") || cornerHide)) hide("corner");
    if (replacedInactivityStop !== state.inactivityStop) replacedInactivityStop = undefined;
    const offRecord = state.offRecord;
    const notice =
      (offRecord?.kind === "prompt" ||
      (offRecord?.kind === "paused" && !offRecord.dismissed && !recordingOffer)
        ? offRecord
        : undefined) ??
      (replacedInactivityStop ? undefined : state.inactivityStop) ??
      state.inactivityWarning ??
      undefined;
    if (!policyResponse && notice !== transcriptionNotice) {
      if (transcriptionNotice || notice) {
        if (recordingOffer) closeOffer("expired");
        else hide("notice");
      }
      if (notice) {
        transcriptionNotice = notice;
        const token = noticeToken;
        try {
          if ("kind" in notice) {
            if (notice.kind === "prompt")
              await render("notice", "Go off the record?", [
                ["off-record-keep", "Keep transcribing"],
                ["off-record-pause", "Discard and pause"],
              ]);
            else
              await render("notice", "Paused, off the record", [
                ["off-record-resume", "Restart transcribing"],
                ["off-record-dismiss", "Dismiss"],
              ]);
          } else if ("minutes" in notice) {
            await render(
              "notice",
              `Transcription stopped after ${notice.minutes} minutes of inactivity`,
              [
                ["inactivity-dismiss", "Dismiss"],
                ["inactivity-resume", "Resume"],
              ],
            );
          } else {
            noticeBody =
              notice.autoStopAt === null
                ? "We haven't heard anything in a while."
                : "We haven't heard anything in a while so we will stop transcribing shortly.";
            await render("notice", "Are you still there?", [
              ["inactivity-keep", "I'm still here"],
              ["inactivity-stop", "Stop transcribing"],
            ]);
          }
        } catch (error) {
          if (noticeToken === token) hide("notice");
          throw error;
        }
        if (lastState !== state) return;
      }
    }
    if (offerConsent && (state.pendingFinish || (consentReady && state.recording))) hide("notice");
    if (recordingOffer && (state.pendingFinish || (state.recording && !noticeCalendar)))
      hide("notice");
    if (!state.recording && !state.pendingFinish) {
      expanded = false;
      hoverSuppressed = false;
      if (!transcriptionNotice && !policyResponse && noticePhase === "ended") hide("notice");
    }
    if (!current()) {
      revoke();
      return;
    }
    pendingFinish = !!state.pendingFinish;
    const offRecordRecordingId = state.offRecordRecordingId;
    options.tray.setTitle(state.upcoming[0]?.title ?? "");
    const entries: MenuEntry[] = [
      { label: "New Note", click: invoke(() => options.actions.newNote()) },
      {
        label: "Start recording new note",
        enabled: !pendingFinish,
        click: invoke(() => {
          if (!pendingFinish) options.actions.startRecording();
        }),
      },
      ...(pendingFinish
        ? [{ label: "Retry finishing", click: invoke(() => options.actions.stopRecording()) }]
        : state.recording && !state.stopping
          ? [{ label: "Stop transcription", click: invoke(() => options.actions.stopRecording()) }]
          : []),
      ...(offRecordRecordingId
        ? [
            {
              label: "Go off the record",
              click: invoke(() => options.actions.requestOffRecord?.(offRecordRecordingId)),
            },
          ]
        : []),
      ...state.upcoming.map((item) => ({
        label: item.title,
        click: invoke(() => options.actions.openMeeting(item.id)),
      })),
      { label: "Open Notes", click: invoke(() => options.actions.openNotes()) },
      { label: "Settings", click: invoke(() => options.actions.openSettings()) },
    ];
    options.tray.setContextMenu(entries);
    if (
      offerConsent ||
      policyResponse ||
      (!pendingFinish &&
        !state.recording &&
        !state.starting &&
        !state.transcriptionWarning &&
        !optimisticRecording)
    ) {
      hide("dock");
    } else {
      await render(
        "dock",
        pendingFinish ? "Finishing needs a retry" : state.liveNote?.title || "Listening",
        pendingFinish
          ? [["notes", "Open note"]]
          : [
              ["notes", "Open note"],
              ...(offRecordRecordingId
                ? [["off-record-request", "Go off the record"] as [string, string]]
                : []),
            ],
      );
      if (expanded) {
        stopTranscriptWarmup();
        await renderTranscript(state);
      } else {
        hide("transcript");
        if (!options.backgroundProof && (state.recording || state.pendingFinish)) {
          const existingTranscript = windows.get("transcript");
          if (
            (!existingTranscript ||
              existingTranscript.isDestroyed() ||
              !shownDocument.get(existingTranscript)?.startsWith("transcript:")) &&
            !transcriptWarmupTimer
          ) {
            transcriptWarmupTimer = setTimeout(() => {
              transcriptWarmupTimer = undefined;
              if (!current() || expanded || !lastState) return;
              if (!lastState.recording && !lastState.pendingFinish) return;
              void renderTranscript(lastState).catch(() => {});
            }, 50);
            transcriptWarmupTimer.unref();
          }
        }
      }
    }
  }
  function renderTranscript(state: Parameters<MeetingSurfaces["update"]>[0]) {
    return render(
      "transcript",
      state.liveNote?.title || "Live transcript",
      state.pendingFinish
        ? [
            ["notes", "Open note"],
            ["transcript", "Collapse live transcript"],
          ]
        : state.speakerTagsPermissionNeeded
          ? [
              ["enable-speaker-tags", "Enable"],
              ["dismiss-speaker-tags", "Dismiss speaker tags permission banner"],
            ]
          : [],
    );
  }
  function answerPolicy(accepted: boolean) {
    const respond = policyResponse;
    if (!respond) return;
    policyResponse = undefined;
    hide("notice");
    respond(accepted);
  }
  async function showTranscribingPolicy(decision: TranscribingPolicyNotice, signal: AbortSignal) {
    if (!current() || signal.aborted) return false;
    hide("notice");
    clearOptimisticRecording();
    hide("dock");
    const app = options.appName ?? "Meeting Notes";
    const event = decision.concurrentEvent;
    const title = event?.title?.trim();
    const overlap = event
      ? `A current event in your calendar matches this policy${title ? `: "${title}"` : ""}.`
      : undefined;
    const confirmation = `By starting ${app} you are confirming this meeting is compliant with your workspace's policies.`;
    let heading: string;
    let description: string;
    let approve: string | undefined;
    switch (decision.outcome) {
      case "block":
        heading = decision.calendarActive
          ? `${app} can't take notes right now`
          : `${app} can't take notes in this meeting`;
        description = overlap ?? "This meeting matches a policy set by your workspace.";
        break;
      case "confirm":
        heading = decision.always ? `Confirm before using ${app}` : `Should you be using ${app}?`;
        description = overlap
          ? `${overlap}

${confirmation}`
          : confirmation;
        approve = `Start ${app}`;
        break;
      case "override":
        heading = `Your workspace policy says not to use ${app}`;
        description = "Only continue if you have a valid reason to override this policy.";
        if (overlap) description = `${overlap} ${description}`;
        approve = "Override and continue";
        break;
      case "unavailable":
        heading = "Checking your workspace policy";
        description = "There was a problem checking your workspace policy. Retrying.";
        approve = "Try now";
        break;
    }
    noticeBody = [decision.rule, description].filter(Boolean).join("\n\n");
    const answer = Promise.withResolvers<boolean>();
    policyResponse = answer.resolve;
    const onAbort = () => {
      if (policyResponse === answer.resolve) answerPolicy(false);
    };
    signal.addEventListener("abort", onAbort, { once: true });
    const links: [string, string][] = [
      ["policy-decline", decision.outcome === "block" ? "Got it" : "Don't take notes"],
    ];
    if (approve) links.push(["policy-accept", approve]);
    try {
      await render("notice", heading, links);
      return await answer.promise;
    } finally {
      signal.removeEventListener("abort", onAbort);
      if (policyResponse === answer.resolve) answerPolicy(false);
    }
  }
  const showHotCorner = () => render("corner", "New Note", [["fresh", "Start transcribing"]]);
  return {
    update,
    setAudioLevels,
    refreshGeometry,
    setAppFocused,
    async showAskToRecord(offer) {
      const now = Date.now();
      if (
        pendingFinish ||
        (offer.expiresAt !== undefined && offer.expiresAt <= now) ||
        blocksNotice()
      )
        return;
      replacedInactivityStop = lastState?.inactivityStop;
      const { title, startsAt, body, calendar, callTitle, joinApp, joinUrl, detectedApp } = offer;
      const phase =
        startsAt !== undefined && startsAt <= now ? "started" : (offer.phase ?? "started");
      clearNativeNotice();
      presentedOffer = offer;
      noticePhase = phase;
      noticeBody = body;
      noticeCalendar = calendar;
      noticeJoinApp = joinApp;
      noticeJoinUrl = joinUrl;
      noticeDetectedApp = detectedApp;
      offerAutoStart = calendar === false && offer.autoStart === true;
      if (offerAutoStart) offerRemaining = AUTO_START_EASE_OUT_98_PERCENT_MS;
      const token = noticeToken;
      noticeAppIcon = undefined;
      const iconKey = detectedApp ?? joinApp?.toLowerCase();
      recordingOffer = true;
      if (calendar === false && options.compactCallOffers === true) {
        compactOffer = true;
        hide("dock");
        const notice = windows.get("notice");
        versions.set("notice", (versions.get("notice") ?? 0) + 1);
        active.delete("notice");
        stopPointerWatch("notice");
        if (notice && !notice.isDestroyed()) notice.hide();
        offerTitle = callTitle ?? title;
        await render("offer", offerTitle, compactOfferLinks());
        if (current() && token === noticeToken && recordingOffer) {
          refreshOfferStart();
          armOfferExpiry();
        }
        return;
      }
      const hideAt = offer.notice?.event.hideAt;
      offer.expiresAt ??=
        calendar === false
          ? now + 120_000
          : typeof hideAt === "number" && Number.isFinite(hideAt)
            ? hideAt
            : (startsAt !== undefined && Number.isFinite(startsAt) ? startsAt : now) + 240_000;
      if (offer.expiresAt <= now) {
        closeOffer("expired");
        return;
      }
      if (!offerAutoStart) {
        noticeExpiry = setTimeout(() => {
          if (current() && token === noticeToken) closeOffer("expired");
        }, offer.expiresAt - now);
        noticeExpiry.unref();
      }
      await render("notice", title, noticeLinks());
      if (token === noticeToken) refreshOfferStart();
      if (iconKey && noticeJoinUrl && options.readMeetingAppIcon) {
        void options
          .readMeetingAppIcon(iconKey)
          .then((icon) => {
            if (
              !icon ||
              !/^data:image\/png;base64,[A-Za-z0-9+/=]+$/.test(icon) ||
              !current() ||
              token !== noticeToken ||
              !recordingOffer
            )
              return;
            noticeAppIcon = icon;
            const w = windows.get("notice");
            const version = versions.get("notice");
            if (!w || w.isDestroyed() || version === undefined || windowRoles.get(w) !== "notice")
              return;
            return w.webContents.executeJavaScript?.(`(() => {
            if (document.body.dataset.meterVersion !== ${JSON.stringify(`notice:${version}`)}) return;
            const slot = document.querySelector('[data-notice-icon]');
            const src = ${JSON.stringify(icon)};
            if (!slot || !src.startsWith('data:image/png;base64,')) return;
            const img = document.createElement('img');
            img.src = src; img.alt = ''; img.width = 24; img.height = 24;
            img.style.borderRadius = '6px'; slot.replaceChildren(img);
          })()`);
          })
          .catch(() => {});
      }
      if (current() && token === noticeToken && recordingOffer && offerAutoStart) armOfferExpiry();
      const delay = startsAt === undefined ? NaN : startsAt - Date.now();
      if (
        current() &&
        token === noticeToken &&
        recordingOffer &&
        phase === "upcoming" &&
        !(calendar && body) &&
        Number.isFinite(delay) &&
        delay <= 2_147_483_647
      ) {
        noticePhaseTimer = setTimeout(
          () => {
            noticePhaseTimer = undefined;
            if (!current() || token !== noticeToken || !recordingOffer || pendingFinish) return;
            noticePhase = "started";
            void render("notice", title, noticeLinks()).catch(() => {});
          },
          Math.max(0, delay),
        );
        noticePhaseTimer.unref();
      }
    },
    showReminder(title) {
      if (blocksNotice()) return Promise.resolve();
      replacedInactivityStop = lastState?.inactivityStop;
      noticePhase = "upcoming";
      clearNativeNotice();
      return render("notice", title, [
        ["notes", "Open Notes"],
        ["dismiss", "Dismiss notification"],
      ]);
    },
    async showCallEnded(openNote) {
      if (!current() || options.backgroundProof || transcriptionNotice || policyResponse) return;
      clearNativeNotice();
      // Electron emits ready-to-show only on the first paint of a window.
      const old = windows.get("notice");
      if (old && !old.isDestroyed()) old.destroy();
      openFinishedNote = openNote;
      noticePhase = "started";
      const token = noticeToken;
      try {
        await render("notice", "Meeting ended", [
          ["open-finished-note", "Open note"],
          ["dismiss", "Dismiss"],
        ]);
      } catch (error) {
        if (token === noticeToken) hide("notice");
        throw error;
      }
      if (!current() || token !== noticeToken) return;
      noticeExpiry = setTimeout(() => hide("notice"), 10_000);
      noticeExpiry.unref();
    },
    showEndPrompt(title) {
      if (transcriptionNotice || policyResponse) return Promise.resolve();
      noticePhase = "ended";
      clearNativeNotice();
      return render("notice", title, [
        ["stop", "Finish"],
        ["dismiss", "Keep recording"],
      ]);
    },
    enableHotCorner(enabled) {
      if (cornerEnabled === enabled) return;
      cornerEnabled = enabled;
      if (!enabled) hide("corner");
    },
    sampleCorner(point) {
      if (!current()) {
        revoke();
        return Promise.resolve();
      }
      if (!cornerEnabled || cornerBusy()) {
        if (cornerInside || active.has("corner") || cornerHide) hide("corner");
        return Promise.resolve();
      }
      const display = options.displayBounds?.(point) ?? options.workArea();
      const bounds = surfaceBounds.get("corner");
      const inTrigger =
        Math.max(point.x - display.x, display.y + display.height - 1 - point.y) <= 32;
      const inPanel =
        cornerInside &&
        active.has("corner") &&
        bounds &&
        point.x >= bounds.x &&
        point.x < bounds.x + bounds.width &&
        point.y >= bounds.y &&
        point.y < bounds.y + bounds.height;
      if (inTrigger || inPanel) {
        clearCornerHide();
        if (inTrigger) cornerDisplay = display;
        const window = windows.get("corner");
        if (
          window &&
          bounds &&
          inTrigger &&
          active.has("corner") &&
          (bounds.x !== display.x || bounds.y !== display.y + display.height - bounds.height)
        )
          positionSurface("corner", window, bounds.width, bounds.height);
        if (cornerInside) return Promise.resolve();
        cornerInside = true;
        return active.has("corner") ? Promise.resolve() : showHotCorner();
      }
      if (cornerInside) {
        cornerInside = false;
        cornerHide = setTimeout(() => {
          cornerHide = undefined;
          if (current()) hide("corner");
          else revoke();
        }, 220);
        cornerHide.unref();
      }
      return Promise.resolve();
    },
    showHotCorner,
    showTranscribingPolicy,
    showQuickChat: () => {
      quickActive = true;
      return render("quick", "Quick Chat", [["quick", "Open Quick Chat"]]);
    },
    async recordingStartFailed(notice) {
      if (!current()) return;
      clearOptimisticRecording();
      if (offerConsent && presentedOffer?.notice === notice) hide("notice");
      refreshOfferStart();
      if (lastState) await update(lastState);
      else hide("dock");
    },
    refreshOfferStart,
    hideNotice: (preserveConsent = false, offer) => {
      if (transcriptionNotice || policyResponse || (offer && offer !== presentedOffer?.notice))
        return;
      if (!preserveConsent || !offerConsent) hide("notice");
    },
    revoke,
    dispose: revoke,
  };
}
