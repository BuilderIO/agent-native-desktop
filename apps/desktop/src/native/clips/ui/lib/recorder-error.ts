import type { MacosPrivacyPane } from "./permission-status.ts";

export function recorderError(message: string): { message: string; panes: MacosPrivacyPane[] } {
  if (/permission|notallowed|not allowed|access denied/i.test(message)) {
    const panes: MacosPrivacyPane[] = /camera/i.test(message)
      ? ["camera"]
      : /microphone/i.test(message)
        ? ["microphone"]
        : ["screen"];
    return {
      message:
        panes[0] === "screen"
          ? "Grant Screen Recording permission in macOS Settings, then restart Clips and try again."
          : "Grant the required macOS permissions below, then try again. If you just changed access, restart Clips before retrying.",
      panes,
    };
  }
  if (message === "Turn off Record system audio for a camera-only recording.")
    return { message, panes: [] };
  return { message: "Something went wrong while preparing the recorder. Try again.", panes: [] };
}
