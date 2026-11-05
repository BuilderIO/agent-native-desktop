// Maps the shell's DesktopUpdateState onto the source's UpdateStatus (lib/updater.ts) and
// decides <UpdateBanner /> (components/UpdateBanner.tsx), so the popover keeps the original's
// states and copy.

export type UpdateStatus =
  | { state: "idle" }
  | { state: "checking" }
  | { state: "not-available" }
  | { state: "available"; version: string }
  | { state: "downloading"; version: string; percent: number }
  | { state: "downloaded"; version: string }
  | { state: "error"; message: string };

export type UpdateBannerView =
  | { kind: "hidden" }
  | { kind: "error"; message: string }
  | { kind: "available" }
  | { kind: "downloading"; percent: number }
  | { kind: "ready"; version: string };

export const IDLE_UPDATE_STATUS: UpdateStatus = { state: "idle" };

function text(value: unknown): string {
  return typeof value === "string" ? value : "";
}

/** Source lib/updater.ts canRunUpdateChecks(): a disabled or local build never leaves idle. */
export function updateStatusFromDesktop(raw: unknown): UpdateStatus {
  if (!raw || typeof raw !== "object") return IDLE_UPDATE_STATUS;
  const value = raw as Record<string, unknown>;
  if (value.enabled === false) return IDLE_UPDATE_STATUS;
  switch (value.status) {
    case "checking":
      return { state: "checking" };
    case "up-to-date":
      return { state: "not-available" };
    case "available":
      return { state: "available", version: text(value.availableVersion) };
    case "downloading": {
      const percent = value.downloadPercent;
      return {
        state: "downloading",
        version: text(value.availableVersion),
        // electron-updater reports 0-100; the source renders `{percent}% complete`.
        percent:
          typeof percent === "number" && Number.isFinite(percent)
            ? Math.max(0, Math.min(100, Math.round(percent)))
            : 0,
      };
    }
    case "downloaded":
      return {
        state: "downloaded",
        version: text(value.downloadedVersion) || text(value.availableVersion),
      };
    case "error":
      return { state: "error", message: text(value.message) || "Update check failed" };
    default:
      // "disabled" and "idle" are the source's silent idle state.
      return IDLE_UPDATE_STATUS;
  }
}

// Source lib/updater.ts runCheckAttempt: an offered update downloads immediately. The shell runs
// autoDownload(false) and has no other update UI, so the popover starts it once.
export function updateWantsAutoDownload(status: UpdateStatus): boolean {
  return status.state === "available";
}

/** Source components/UpdateBanner.tsx: which banner (if any) the status renders. */
export function updateBannerView(
  status: UpdateStatus,
  dismissedErrorMessage: string | null = null,
): UpdateBannerView {
  if (status.state === "idle" || status.state === "checking" || status.state === "not-available") {
    return { kind: "hidden" };
  }
  if (status.state === "error") {
    return status.message === dismissedErrorMessage
      ? { kind: "hidden" }
      : { kind: "error", message: status.message };
  }
  if (status.state === "available") return { kind: "available" };
  if (status.state === "downloading") {
    return { kind: "downloading", percent: status.percent };
  }
  return { kind: "ready", version: status.version };
}
