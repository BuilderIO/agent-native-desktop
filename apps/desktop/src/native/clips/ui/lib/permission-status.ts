import { bridge } from "../controller.ts";
import { isMacPlatform } from "./platform.ts";

export type MacosPrivacyPane =
  | "camera"
  | "microphone"
  | "screen"
  | "speech"
  | "accessibility"
  | "input-monitoring";
export type PermissionStatuses = Record<
  "screen" | "camera" | "microphone" | "speech" | "accessibility" | "inputMonitoring",
  boolean | null
>;
export async function readPermissionStatuses(): Promise<PermissionStatuses | null> {
  if (!isMacPlatform()) return null;
  try {
    const result = await bridge().request("permissions");
    if (!result || typeof result !== "object") return null;
    const field = (key: keyof PermissionStatuses) => {
      const value = (result as Record<string, unknown>)[key];
      return typeof value === "boolean" ? value : null;
    };
    return {
      screen: field("screen"),
      camera: field("camera"),
      microphone: field("microphone"),
      speech: field("speech"),
      accessibility: field("accessibility"),
      inputMonitoring: field("inputMonitoring"),
    };
  } catch {
    return null;
  }
}
export function permissionStatusForPane(
  pane: MacosPrivacyPane,
  statuses: PermissionStatuses | null,
): boolean | null {
  return statuses?.[pane === "input-monitoring" ? "inputMonitoring" : pane] ?? null;
}
export async function requestOrOpenPermission(
  pane: MacosPrivacyPane,
  {
    onOpenSettings,
    onRecheck,
  }: { onOpenSettings: (pane: MacosPrivacyPane) => void; onRecheck?: () => void },
): Promise<void> {
  onOpenSettings(pane);
  onRecheck?.();
}
