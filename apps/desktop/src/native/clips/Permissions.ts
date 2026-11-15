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
export async function requestRecorderScreenPermission(
  platform: string,
  registerIfMissing = false,
): Promise<boolean> {
  if (platform !== "darwin") return true;
  const status = Electron.systemPreferences.getMediaAccessStatus("screen");
  if (status === "granted") return true;
  if (status === "restricted" || (status === "denied" && !registerIfMissing)) return false;
  try {
    await Electron.desktopCapturer.getSources({
      types: ["screen"],
      thumbnailSize: registerIfMissing ? { width: 1, height: 1 } : { width: 0, height: 0 },
    });
  } catch (error) {
    const current = Electron.systemPreferences.getMediaAccessStatus("screen");
    if (current === "denied" || current === "restricted") return false;
    throw error;
  }
  return Electron.systemPreferences.getMediaAccessStatus("screen") === "granted";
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
