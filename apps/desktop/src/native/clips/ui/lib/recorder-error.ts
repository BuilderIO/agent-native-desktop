import type { MacosPrivacyPane } from "./permission-status.ts";

export interface RecorderErrorCopy {
  kind: "recording" | "speech";
  message: string;
  panes: MacosPrivacyPane[];
}

export function recorderError(message: string): RecorderErrorCopy {
  // Current Clips app MACOS_SPEECH_PERMISSION_MESSAGE (lib/permissions.ts) with its
  // speech + microphone panes (app.tsx 5503).
  if (/speech/i.test(message))
    return {
      kind: "speech",
      message:
        "Grant Speech Recognition and Microphone access, then try again. If you just changed access, restart Clips before retrying.",
      panes: ["speech", "microphone"],
    };
  if (/permission|notallowed|not allowed|access denied/i.test(message)) {
    const panes: MacosPrivacyPane[] = /camera/i.test(message)
      ? ["camera"]
      : /microphone/i.test(message)
        ? ["microphone"]
        : ["screen"];
    return {
      kind: "recording",
      message:
        panes[0] === "screen"
          ? "Grant Screen Recording permission in macOS Settings, then restart Clips and try again."
          : "Grant the required macOS permissions below, then try again. If you just changed access, restart Clips before retrying.",
      panes,
    };
  }
  if (message === "Turn off Record system audio for a camera-only recording.")
    return { kind: "recording", message, panes: [] };
  return {
    kind: "recording",
    message: "Something went wrong while preparing the recorder. Try again.",
    panes: [],
  };
}
