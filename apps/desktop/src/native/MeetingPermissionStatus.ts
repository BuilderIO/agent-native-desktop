import type * as Electron from "electron";
import type { PermissionStatuses } from "@agent-native/native/meeting-desktop-electron";

export const MAC_PERMISSION_SETTINGS_URLS = {
  microphone: "x-apple.systempreferences:com.apple.preference.security?Privacy_Microphone",
  "system-audio": "x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture",
  accessibility: "x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility",
  calendar: "x-apple.systempreferences:com.apple.preference.security?Privacy_Calendars",
};

const mediaStatus = (status: string): "granted" | "denied" | "unknown" =>
  status === "granted"
    ? "granted"
    : status === "denied" || status === "restricted"
      ? "denied"
      : "unknown";

type Preferences = Pick<
  Electron.SystemPreferences,
  "getMediaAccessStatus" | "isTrustedAccessibilityClient"
>;

export function readMeetingCapturePermissions(
  preferences: Preferences,
): Omit<PermissionStatuses, "calendar"> {
  return {
    microphone: mediaStatus(preferences.getMediaAccessStatus("microphone")),
    "system-audio": mediaStatus(preferences.getMediaAccessStatus("screen")),
    accessibility: preferences.isTrustedAccessibilityClient(false) ? "granted" : "denied",
  };
}

export function meetingCapturePermissionGranted(
  statuses: Omit<PermissionStatuses, "calendar">,
  sources = { systemAudio: true },
): boolean {
  return (
    statuses.microphone === "granted" &&
    (!sources.systemAudio || statuses["system-audio"] === "granted")
  );
}

export async function readMeetingPermissionStatuses(
  preferences: Pick<
    Electron.SystemPreferences,
    "getMediaAccessStatus" | "isTrustedAccessibilityClient"
  >,
  calendarStatus: () => Promise<unknown>,
): Promise<PermissionStatuses> {
  let calendar: PermissionStatuses["calendar"] = "unknown";
  try {
    const value = await calendarStatus();
    if (
      value !== null &&
      typeof value === "object" &&
      "status" in value &&
      value.status === "ok" &&
      "permission" in value
    )
      calendar = mediaStatus(typeof value.permission === "string" ? value.permission : "unknown");
  } catch {
    /* A failed native probe never implies a grant. */
  }
  return {
    ...readMeetingCapturePermissions(preferences),
    calendar,
  };
}
