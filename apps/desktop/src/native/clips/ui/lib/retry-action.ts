import type { MacosPrivacyPane } from "./permission-status.ts";
import type { RecorderErrorCopy } from "./recorder-error.ts";

/** What the recorder's "Try again" control should do for the current failure. */
export type RetryTarget =
  | { action: "open-permission"; pane: MacosPrivacyPane }
  | { action: "click"; id: "retry" | "camera" | "mic" | "start" | "refresh" };

/**
 * Source app.tsx:5490-5526: a capture-permission banner's "Try again" retries recording; the port's
 * faithful equivalent is requestOrOpenPermission (lib/permission-status.ts:49), which asks the OS
 * for access first and opens System Settings only when denied or unavailable. Any other failure
 * retries the capture action that failed.
 */
export function retryTarget({
  retry,
  permissionRecording,
  failureKind,
  bannerPanes,
  lastPane,
}: {
  retry: string;
  permissionRecording: boolean;
  failureKind: RecorderErrorCopy["kind"];
  bannerPanes: MacosPrivacyPane[];
  lastPane: MacosPrivacyPane;
}): RetryTarget {
  if (permissionRecording || failureKind === "speech")
    return { action: "open-permission", pane: bannerPanes[0] ?? lastPane };
  if (retry === "settings") return { action: "open-permission", pane: lastPane };
  if (retry === "upload") return { action: "click", id: "retry" };
  if (retry === "camera") return { action: "click", id: "camera" };
  if (retry === "microphone") return { action: "click", id: "mic" };
  if (retry === "recording") return { action: "click", id: "start" };
  return { action: "click", id: "refresh" };
}
