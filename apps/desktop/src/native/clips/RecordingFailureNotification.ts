// Desktop notifications for a recording that failed to start, upload or save. Mirrors the
// current Clips app (lib/recording-failure-notifications.ts): validate the request, dedupe by
// id, suppress while the recorder is already on screen, otherwise post an OS notification.
import * as Electron from "electron";

export type RecordingFailureKind = "start" | "upload" | "save";

export interface RecordingFailureRequest {
  kind: RecordingFailureKind;
  id: string;
  localCopyVerified: boolean;
  visible?: boolean;
}

export type RecordingFailureResult =
  | { status: "submitted" }
  | { status: "denied" }
  | { status: "suppressed" }
  | { status: "duplicate" }
  | { status: "failed"; reason: "invalid-request" | "unexpected" };

export interface RecordingFailureNotifierDeps {
  supported: () => boolean;
  send: (notification: { title: string; body: string }) => void;
}

// Current Clips app desktopRecordingFailureCopy (desktop/src/i18n/en-US.ts).
const copy: Record<RecordingFailureKind, { title: string; body: string }> = {
  start: {
    title: "Recording couldn’t start",
    body: "Open Clips to review the recording issue.",
  },
  upload: { title: "Clip couldn’t upload", body: "Open Clips to review recovery options." },
  save: {
    title: "Clip couldn’t be saved",
    body: "A complete local copy is not confirmed. Open Clips to review recovery options.",
  },
};

const kinds = new Set<RecordingFailureKind>(["start", "upload", "save"]);

const electronDeps: RecordingFailureNotifierDeps = {
  supported: () => Electron.Notification.isSupported(),
  send: (notification) => {
    new Electron.Notification({ ...notification, silent: true }).show();
  },
};

export function createRecordingFailureNotifier(deps: RecordingFailureNotifierDeps = electronDeps) {
  const attempted = new Set<string>();
  return function notifyRecordingFailure(request: RecordingFailureRequest): RecordingFailureResult {
    if (
      !kinds.has(request.kind) ||
      !request.id.trim() ||
      typeof request.localCopyVerified !== "boolean"
    )
      return { status: "failed", reason: "invalid-request" };
    if (attempted.has(request.id)) return { status: "duplicate" };
    attempted.add(request.id);
    if (request.visible) return { status: "suppressed" };
    if (!deps.supported()) return { status: "denied" };
    try {
      deps.send(copy[request.kind]);
      return { status: "submitted" };
    } catch {
      return { status: "failed", reason: "unexpected" };
    }
  };
}
