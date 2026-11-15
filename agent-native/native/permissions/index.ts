type MacPermission = "screen-recording" | "accessibility" | "full-disk-access";
import type { NativeCapability, NativeManifest } from "../manifest.ts";

export type Permission = MacPermission | "microphone" | "camera" | "calendar" | "input-monitoring";
export type PermissionState =
  | "granted"
  | "denied"
  | "not-determined"
  | "restricted"
  | "write-only"
  | "unknown"
  | "unavailable";
export interface PermissionPlatform {
  platform: string;
  getMediaAccessStatus(media: "screen" | "microphone" | "camera"): string;
  isAccessibilityTrusted(): boolean;
  calendarStatus?(): Promise<unknown>;
  requestCalendarAccess?(): Promise<void>;
  inputMonitoringStatus?(): Promise<unknown>;
  requestInputMonitoringAccess?(): Promise<void>;
  showMacHelper(permission: MacPermission): Promise<void>;
  openSettings(url: string): Promise<void>;
}
const urls = {
  microphone: "x-apple.systempreferences:com.apple.preference.security?Privacy_Microphone",
  camera: "x-apple.systempreferences:com.apple.preference.security?Privacy_Camera",
} as const;
const mediaState = (value: string): PermissionState =>
  value === "granted" || value === "denied" || value === "not-determined" || value === "restricted"
    ? value
    : "unknown";
export class PermissionStateAdapter {
  private readonly host: PermissionPlatform;
  private inputMonitoringRequested = false;
  constructor(host: PermissionPlatform) {
    this.host = host;
  }
  async state(permission: Permission): Promise<PermissionState> {
    if (this.host.platform !== "darwin") return "unavailable";
    switch (permission) {
      case "screen-recording":
        return mediaState(this.host.getMediaAccessStatus("screen"));
      case "microphone":
      case "camera":
        return mediaState(this.host.getMediaAccessStatus(permission));
      case "accessibility":
        return this.host.isAccessibilityTrusted() ? "granted" : "denied";
      case "full-disk-access":
        return "unknown";
      case "input-monitoring": {
        if (!this.host.inputMonitoringStatus) return "unavailable";
        const value = await this.host.inputMonitoringStatus();
        return value === true ? "granted" : value === false ? "denied" : "unknown";
      }
      case "calendar":
        return "unavailable";
    }
  }
  async openGrantHelp(permission: Permission): Promise<void> {
    if (this.host.platform !== "darwin") throw new Error("Permissions unavailable");
    if (permission === "input-monitoring") {
      try {
        if (!this.inputMonitoringRequested && this.host.requestInputMonitoringAccess) {
          await this.host.requestInputMonitoringAccess();
          this.inputMonitoringRequested = true;
        }
      } finally {
        // macOS only presents the request once. The pane is still actionable when the
        // helper fails or a previous process already requested access.
        await this.host.openSettings(
          "x-apple.systempreferences:com.apple.preference.security?Privacy_ListenEvent",
        );
      }
      return;
    }
    if (permission === "accessibility") {
      await this.host.openSettings(
        "x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility",
      );
      await this.host.showMacHelper(permission);
      return;
    }
    if (permission === "calendar")
      throw new Error("Use a connected calendar provider in your workspace");
    if (permission === "microphone" || permission === "camera")
      await this.host.openSettings(urls[permission]);
    else await this.host.showMacHelper(permission);
  }
}
const permissionFor: Partial<Record<NativeCapability, Permission>> = {
  "capture.screen@1": "screen-recording",
  "capture.audio@1": "microphone",
  "capture.camera@1": "camera",
  "dictation.insert@1": "accessibility",
  "computer.observe@1": "accessibility",
  "computer.control@1": "accessibility",
};
export function appPermissions(
  uses: readonly NativeCapability[],
  hotkeys: NativeManifest["hotkeys"] = [],
): Permission[] {
  const rawModifier =
    uses.includes("hotkeys@1") &&
    hotkeys.some((key) => key.default.toLowerCase().split("+").includes("fn"));
  return [
    ...new Set([
      ...uses.flatMap((capability) =>
        permissionFor[capability] ? [permissionFor[capability]!] : [],
      ),
      ...(rawModifier ? ["input-monitoring" as const] : []),
    ]),
  ];
}
