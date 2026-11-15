/**
 * Pure meeting-capture permission flow. Native effects are injected, there is no runtime
 * Electron import, and construction has no startup side effect. `prepare` runs only on real
 * recording demand supplied by the caller.
 */

export type MeetingCapturePermissionStatus = "granted" | "denied" | "unknown";

export type MeetingCaptureStatuses = {
  microphone: MeetingCapturePermissionStatus;
  "system-audio": MeetingCapturePermissionStatus;
  accessibility: MeetingCapturePermissionStatus;
};

export type MeetingCaptureAccessDependencies = {
  /** Reads the current native permission statuses. Never treated as truthy. */
  statuses(): MeetingCaptureStatuses;
  /** Asks for microphone access once, resolving whether the request completed. */
  askMicrophone(): Promise<boolean>;
  /** Requests screen/system-audio capture; the host supplies the actual picker. */
  requestScreen(): Promise<void>;
  /** Requests accessibility access. Only ever used by `fix`, never by `prepare`. */
  requestAccessibility(): void;
  /** Opens the in-app guide that points the user at the OS settings panes. */
  showGuide(): Promise<void>;
  /** Notifies the host that permission state may have changed so menus refresh. */
  changed(): void;
};

/** One generic failure surface: never leaks a native or OS error detail. */
const CAPTURE_PERMISSION_ERROR = "Meeting capture permission required";

export function createMeetingCaptureAccess(dependencies: MeetingCaptureAccessDependencies): {
  prepare(isCurrent: () => boolean, sources?: { systemAudio: boolean }): Promise<void>;
  fix(isCurrent: () => boolean, sources?: { systemAudio: boolean }): Promise<void>;
} {
  async function requireMicrophone(isCurrent: () => boolean): Promise<boolean> {
    let status = dependencies.statuses().microphone;
    if (status === "unknown") {
      if (!isCurrent()) return false;
      await dependencies.askMicrophone();
      if (!isCurrent()) return false;
      status = dependencies.statuses().microphone;
    }
    if (status !== "granted") {
      if (!isCurrent()) return false;
      await dependencies.showGuide();
      if (!isCurrent()) return false;
      throw new Error(CAPTURE_PERMISSION_ERROR);
    }
    return true;
  }

  async function requireSystemAudio(isCurrent: () => boolean): Promise<boolean> {
    let status = dependencies.statuses()["system-audio"];
    if (status === "unknown") {
      if (!isCurrent()) return false;
      await dependencies.requestScreen();
      if (!isCurrent()) return false;
      status = dependencies.statuses()["system-audio"];
    }
    if (status !== "granted") {
      if (!isCurrent()) return false;
      await dependencies.showGuide();
      if (!isCurrent()) return false;
      throw new Error(CAPTURE_PERMISSION_ERROR);
    }
    return true;
  }

  return {
    /**
     * Called only when a recording is actually requested. Checks the current
     * validity around every await so a superseded request can neither prompt
     * nor adopt another request's permission work.
     */
    async prepare(isCurrent, sources = { systemAudio: true }) {
      if (!isCurrent()) return;
      if (!(await requireMicrophone(isCurrent))) return;
      if (!isCurrent()) return;
      if (sources.systemAudio && !(await requireSystemAudio(isCurrent))) return;
    },

    /**
     * User-chosen repair. Prompts only the permissions that are still unknown
     * or (for accessibility) not granted, shows the guide if anything is still
     * missing, and always refreshes the menu after a valid pass.
     */
    async fix(isCurrent, sources = { systemAudio: true }) {
      if (!isCurrent()) return;
      if (dependencies.statuses().microphone === "unknown") {
        if (!isCurrent()) return;
        await dependencies.askMicrophone();
        if (!isCurrent()) return;
      }
      if (sources.systemAudio && dependencies.statuses()["system-audio"] === "unknown") {
        if (!isCurrent()) return;
        await dependencies.requestScreen();
        if (!isCurrent()) return;
      }
      if (dependencies.statuses().accessibility !== "granted") {
        if (!isCurrent()) return;
        dependencies.requestAccessibility();
      }
      if (!isCurrent()) return;
      const statuses = dependencies.statuses();
      const missing =
        statuses.microphone !== "granted" ||
        (sources.systemAudio && statuses["system-audio"] !== "granted") ||
        statuses.accessibility !== "granted";
      if (missing) {
        if (!isCurrent()) return;
        await dependencies.showGuide();
        if (!isCurrent()) return;
      }
      dependencies.changed();
    },
  };
}

/**
 * Resolve the capture sources at demand time rather than at bind time, so the
 * desktop host forwards the user's audio-source preference: a microphone-only
 * choice must not ask for screen recording, and a preference changed after the
 * host was constructed is honored on the next recording.
 */
export function prepareCaptureWith(
  access: Pick<ReturnType<typeof createMeetingCaptureAccess>, "prepare">,
  sources: () => { systemAudio: boolean },
  isCurrent: () => boolean,
): Promise<void> {
  return access.prepare(isCurrent, sources());
}
