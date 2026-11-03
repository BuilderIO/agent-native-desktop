import * as Electron from "electron";

const macPanes = {
  camera: "Privacy_Camera",
  microphone: "Privacy_Microphone",
  screen: "Privacy_ScreenCapture",
  speech: "Privacy_SpeechRecognition",
  accessibility: "Privacy_Accessibility",
  "input-monitoring": "Privacy_ListenEvent",
};
const windowsPanes = {
  camera: "privacy-webcam",
  microphone: "privacy-microphone",
  screen: "privacy",
  speech: "privacy-speechtyping",
  accessibility: "easeofaccess",
  "input-monitoring": "privacy",
};
export function recorderPermissions(platform: string) {
  if (platform !== "darwin") return null;
  const media = (kind: "screen" | "camera" | "microphone") => {
    const status = Electron.systemPreferences.getMediaAccessStatus(kind);
    return status === "unknown" ? null : status === "granted";
  };
  return {
    screen: media("screen"),
    camera: media("camera"),
    microphone: media("microphone"),
    speech: null,
    accessibility: Electron.systemPreferences.isTrustedAccessibilityClient(false),
    inputMonitoring: null,
  };
}
export async function openRecorderPermission(platform: string, pane: unknown) {
  if (typeof pane !== "string" || !Object.hasOwn(macPanes, pane))
    throw new Error("Unknown permission settings");
  const key = pane as keyof typeof macPanes;
  if (platform === "darwin")
    return Electron.shell.openExternal(
      `x-apple.systempreferences:com.apple.settings.PrivacySecurity.extension?${macPanes[key]}`,
    );
  if (platform === "win32") return Electron.shell.openExternal(`ms-settings:${windowsPanes[key]}`);
  throw new Error("Open your system permission settings to allow recording access.");
}
