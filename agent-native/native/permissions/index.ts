type MacPermission = "screen-recording" | "accessibility" | "full-disk-access";
import type { NativeCapability } from "../../capabilities/manifest.ts";

export type Permission = MacPermission | "microphone" | "camera" | "calendar";
export type PermissionState =
  | "granted"
  | "denied"
  | "not-determined"
  | "restricted"
  | "unknown"
  | "unavailable";
export interface PermissionPlatform {
  platform: string;
  getMediaAccessStatus(media: "screen" | "microphone" | "camera"): string;
  isAccessibilityTrusted(): boolean;
  calendarStatus?(): Promise<unknown>;
  showMacHelper(permission: MacPermission): Promise<void>;
  openSettings(url: string): Promise<void>;
}
const urls = {
  microphone: "x-apple.systempreferences:com.apple.preference.security?Privacy_Microphone",
  camera: "x-apple.systempreferences:com.apple.preference.security?Privacy_Camera",
  calendar: "x-apple.systempreferences:com.apple.preference.security?Privacy_Calendars",
} as const;
const mediaState = (value: string): PermissionState =>
  value === "granted" || value === "denied" || value === "not-determined" || value === "restricted"
    ? value
    : "unknown";
export class PermissionStateAdapter {
  private readonly host: PermissionPlatform;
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
        return this.host.isAccessibilityTrusted() ? "granted" : "unknown";
      case "full-disk-access":
        return "unknown";
      case "calendar": {
        if (!this.host.calendarStatus) return "unavailable";
        const result = await this.host.calendarStatus();
        if (!result || typeof result !== "object" || !("status" in result)) return "unknown";
        if (result.status === "unavailable") return "unavailable";
        if (result.status !== "ok" || !("granted" in result) || typeof result.granted !== "boolean")
          return "unknown";
        return result.granted ? "granted" : "denied";
      }
    }
  }
  async openGrantHelp(permission: Permission): Promise<void> {
    if (this.host.platform !== "darwin") throw new Error("Permissions unavailable");
    if (permission === "microphone" || permission === "camera" || permission === "calendar")
      await this.host.openSettings(urls[permission]);
    else await this.host.showMacHelper(permission);
  }
}
const permissionFor: Partial<Record<NativeCapability, Permission>> = {
  "capture.screen@1": "screen-recording",
  "capture.audio@1": "microphone",
  "capture.camera@1": "camera",
  "calendar.read@1": "calendar",
};
export function appPermissions(uses: readonly NativeCapability[]): Permission[] {
  return [
    ...new Set(
      uses.flatMap((capability) => (permissionFor[capability] ? [permissionFor[capability]!] : [])),
    ),
  ];
}
