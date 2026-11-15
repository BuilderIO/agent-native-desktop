import type { MacosPrivacyPane } from "./permission-status.ts";

export interface RecorderErrorCopy {
  kind: "recording" | "speech" | "storage" | "session-expired" | "server-unavailable";
  message: string;
  panes: MacosPrivacyPane[];
}

// Current Clips app STORAGE_SETUP_HELP_TEXT (app.tsx 499) + isStorageSetupFailureMessage
// (lib/recording-request.ts:30): a storage denial routes to the storage-connection banner.
const STORAGE_SETUP_HELP_TEXT =
  "Clips is 100% free and open source, so you need to hook up a way to store your clips. Connect storage with Builder.io for free-tier storage and AI, or use S3-compatible object storage and your own LLM keys.";
const STORAGE_SETUP_FAILURE =
  /video storage is not connected|no video storage configured|file upload provider|storage provider|(?:connect|use) builder|s3-compatible/i;
const UNSAFE_ERROR_DETAIL =
  /error invoking remote method|remote method|\bat .*\(.*:\d+:\d+\)|\/Users\/|[A-Za-z]:\\\\|\.(?:ts|tsx|js|mjs|cjs|rs):\d+|node_modules|\belectron\b/i;
const PERMISSION_FAILURE = /permission|notallowed|not allowed|access denied/i;
/** Source lib/permissions.ts MACOS_UPDATE_RESTART_MESSAGE: shown instead of a permission
 *  banner when a capture permission failure happens while an update waits for a restart. */
export const UPDATE_RESTART_MESSAGE =
  "An update was downloaded and needs a restart to finish installing. Restart Clips, then record again.";

/** Source app.tsx:5592-5602 `permissionPanesForRecording`: the recording-permission banner's
 *  open-settings buttons come from the current capture config, never from the error text. */
export function recordingPermissionPanes(
  mode: "screen" | "screen-camera" | "camera",
  cameraOn: boolean,
  micOn: boolean,
): MacosPrivacyPane[] {
  const panes: MacosPrivacyPane[] = [];
  if (mode !== "camera") panes.push("screen");
  if (micOn) panes.push("microphone", "speech");
  if (mode !== "screen" && cameraOn) panes.push("camera");
  return Array.from(new Set(panes));
}

/** Whether a recorder message is a capture-permission failure (the source's banner condition). */
export const isPermissionFailure = (message: string): boolean => PERMISSION_FAILURE.test(message);

/** Source app.tsx 5513-5522: a failure that is only about Screen Recording shows the Screen button alone. The
 *  source decides this by comparing the message to MACOS_SCREEN_PERMISSION_MESSAGE; the desktop host's message for
 *  the same condition names screen recording, so match that instead of offering microphone and speech panes the
 *  person was never blocked on. */
export const isScreenOnlyPermissionFailure = (message: string): boolean =>
  /screen recording permission/i.test(message) && !/camera|microphone|speech/i.test(message);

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
  if (PERMISSION_FAILURE.test(message)) {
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
  if (STORAGE_SETUP_FAILURE.test(message))
    return { kind: "storage", message: STORAGE_SETUP_HELP_TEXT, panes: [] };
  // Source app.tsx 5509-5512: a start that reports RECORDING_SESSION_EXPIRED / RECORDING_SERVER_UNAVAILABLE
  // gets its own recovery banner instead of the raw message. The port's host surfaces the same two
  // conditions as "Sign into Clips before ..." (401/no identity) and "Could not verify sign-in ..."
  // (the auth check itself failed); map both to the source's copy so no raw technical sentence shows.
  if (/sign into clips/i.test(message))
    return { kind: "session-expired", message: "Sign in again to start recording.", panes: [] };
  if (/could not verify sign-in/i.test(message))
    return {
      kind: "server-unavailable",
      message: "Check your connection, then try starting the recording again.",
      panes: [],
    };
  if (message === "Turn off Record system audio for a camera-only recording.")
    return { kind: "recording", message, panes: [] };
  // Source renders the raw recError for an unrecognised message (app.tsx 5514). Keep that plain
  // sentence when it is user-facing, and only fall back to a generic one when the text looks
  // like an Electron IPC wrapper, a stack frame or a filesystem path - a raw technical string
  // must never surface (brief item 2 / the earlier IPC-wrapper fix).
  if (message && !UNSAFE_ERROR_DETAIL.test(message))
    return { kind: "recording", message, panes: [] };
  return {
    kind: "recording",
    message: "Something went wrong while preparing the recorder. Try again.",
    panes: [],
  };
}

/** The desktop host owns capture access; the standalone app name is not the TCC entry. */
const DESKTOP_PRODUCT_NAME = "Agent-Native";

/** No user-facing recovery copy may send someone looking for the standalone product in macOS
 *  Settings or ask them to restart it: the bundle macOS lists, and the process they restart, is
 *  Agent-Native. Only the product name is replaced, never the rest of a source sentence. */
export function agentNativeNaming(message: string): string {
  return message.replace(/\bClips\b/g, DESKTOP_PRODUCT_NAME);
}

/** The source's update-restart sentence with the desktop host named. */
export const desktopUpdateRestartMessage = agentNativeNaming(UPDATE_RESTART_MESSAGE);

export function desktopRecorderError(message: string): RecorderErrorCopy {
  // Only the product name changes: the source sentence already says what to do (grant Screen Recording in macOS
  // Settings, then restart and try again), and the relaunch button next to it is that restart. Rewriting the
  // sentence is how a port drifts away from the app it copies.
  return { ...recorderError(message), message: agentNativeNaming(recorderError(message).message) };
}
