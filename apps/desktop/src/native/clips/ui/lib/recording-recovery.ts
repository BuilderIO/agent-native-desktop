import type { RecoveryEntry } from "../../RecoveryStore.ts";
import { desktopRecoveryCopy } from "../i18n/en-US.ts";

export interface PendingBrowserRecordingUpload {
  kind: "browser";
  recordingId: string;
  serverUrl: string;
  durationMs: number;
  width?: number | null;
  height?: number | null;
  bytes: number;
  hasAudio: boolean;
  hasCamera: boolean;
  savedAt: string;
  lastAttemptAt?: string | null;
  lastError?: string | null;
  retryCount: number;
  chunkCount: number;
  mimeType: string;
  uploadAttemptId?: string | null;
}

export interface PendingNativeUpload {
  kind: "native";
  recordingId: string;
  serverUrl: string;
  folderPath?: string;
  durationMs: number;
  width?: number | null;
  height?: number | null;
  bytes: number;
  hasAudio: boolean;
  hasCamera: boolean;
  savedAt: string;
  lastAttemptAt?: string | null;
  lastError?: string | null;
  retryCount: number;
  corrupt?: boolean;
  recovery?: RecoveryEntry["recovery"];
  verifying?: boolean;
}

export type PendingDesktopUpload = PendingNativeUpload | PendingBrowserRecordingUpload;
export type RecoveryLookupError = {
  kind: PendingDesktopUpload["kind"];
  cause: unknown;
};
// Source shouldShowRecordingRecoveryBanner (lib/recording-recovery.ts:65): the popover's
// recovery entry shows only on the recorder view when the user is signed in or has local files.
export function shouldShowRecordingRecoveryBanner(
  view: string,
  authenticated: boolean,
  hasLocalFiles = false,
): boolean {
  return view === "recorder" && (authenticated || hasLocalFiles);
}

export function recordingRecoveryKey(upload: PendingDesktopUpload): string {
  return `${upload.kind}:${upload.recordingId}`;
}

export function classifyRecordingRecoveryError(
  message: string,
  options: {
    storageRequired?: boolean;
    incomplete?: boolean;
    actionError?: boolean;
  } = {},
) {
  if (options.storageRequired) return "storageRequired";
  if (options.incomplete) return "recordingIncomplete";
  if (message === desktopRecoveryCopy.reviewFiles) return "reviewFiles";
  if (/audio.{0,80}(?:requires|needs|missing).{0,16}ffmpeg/i.test(message))
    return "audioNeedsFfmpeg";
  if (
    /(?:requires|needs|missing).{0,16}ffmpeg|ffmpeg.{0,30}(?:not found|unavailable|missing)/i.test(
      message,
    )
  )
    return "processingNeedsFfmpeg";
  if (
    /folder.{0,30}(?:unavailable|fail)|(?:could not|cannot|failed to).{0,16}open.{0,20}folder/i.test(
      message,
    )
  )
    return "folderOpenFailed";
  if (/export.{0,30}fail/i.test(message)) return "exportFailed";
  if (/(?:writing|sav(?:e|ing)).{0,30}(?:recording|fail)|save failed/i.test(message))
    return "localSaveFailed";
  if (/ffmpeg|finaliz|mux|source.{0,16}bytes|corrupt/i.test(message)) return "recordingIncomplete";
  if (
    /upload.{0,40}(?:fail|interrupt|disconnect|timeout)|network.{0,20}(?:error|fail)/i.test(message)
  )
    return "uploadInterrupted";
  if (options.actionError) return "recoveryActionFailed";
  return "recordingNeedsAttention";
}

export function recordingRecoverySeverity(
  messages: readonly (string | null | undefined)[],
  options: { incomplete?: boolean; inProgress?: boolean } = {},
): "neutral" | "warning" | "error" {
  if (options.inProgress) return "neutral";
  if (
    options.incomplete ||
    messages.some((message) => {
      const kind = classifyRecordingRecoveryError(message || "");
      return kind === "recordingIncomplete" || kind === "localSaveFailed";
    })
  )
    return "error";
  return "warning";
}

// Source serverUrlForPendingUpload (app.tsx 564): the recovery row names the server the recorder
// currently uploads to (a labs/beta move is reflected), never a fixed origin.
export function pendingUploadsFromRecovery(
  entries: readonly RecoveryEntry[],
  serverUrl: string,
): PendingNativeUpload[] {
  return entries
    .filter((entry) => entry.phase !== "completed")
    .map((entry) => ({
      kind: "native",
      recordingId: entry.id,
      serverUrl,
      durationMs: entry.durationMs,
      bytes: entry.bytes,
      savedAt: entry.savedAt,
      hasAudio: false,
      hasCamera: false,
      retryCount: 0,
      corrupt: entry.phase === "capturing",
      recovery: entry.recovery,
      verifying: entry.phase === "verify",
      lastError:
        entry.phase === "refused"
          ? "Upload stopped. Your recording is saved on this device."
          : "Upload interrupted",
    }));
}
