import { useCallback, useEffect, useRef, useState } from "react";
import { bridge } from "./controller.ts";
import { desktopRecoveryCopy } from "./i18n/en-US.ts";
import {
  RecordingRecovery,
  RecordingRecoveryPage,
  type RecordingRecoveryState,
} from "./components/RecordingRecovery.tsx";
import {
  pendingUploadsFromRecovery,
  shouldShowRecordingRecoveryBanner,
  type PendingDesktopUpload,
} from "./lib/recording-recovery.ts";
import type { RecoveryEntry } from "../RecoveryStore.ts";

type Entry = RecoveryEntry;
const initial: RecordingRecoveryState = {
  uploads: [],
  localFiles: [],
  localFilesError: null,
  localFilesUploading: false,
  localFilesStorageStatus: "unavailable",
  lookupErrors: [],
  actionErrors: {},
  refreshing: false,
  retryingUploadId: null,
  retryingUploadStatus: null,
  exportingUploadId: null,
  authenticated: false,
  finalizing: false,
};
export function RecoveryRoot({
  children,
}: {
  children: (entry: React.ReactNode) => React.ReactNode;
}) {
  const [state, setState] = useState(initial);
  const [open, setOpen] = useState(false);
  const mounted = useRef(true);
  const refreshSequence = useRef(0);
  const accountEpoch = useRef(0);
  const inFlight = useRef<{ key: string; cancelled: boolean } | null>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const refresh = useCallback(async () => {
    const sequence = ++refreshSequence.current;
    setState((s) => ({ ...s, refreshing: true }));
    try {
      // Source serverUrlForPendingUpload (app.tsx 564): name the server the recorder currently
      // uploads to, so a labs/beta move is reflected instead of a fixed origin.
      const server = (await bridge()
        .request("serverUrl")
        .catch(() => "")) as string;
      const rows = (await bridge().request("recoveryList")) as Entry[];
      if (!mounted.current || sequence !== refreshSequence.current) return;
      setState((s) => ({
        ...s,
        authenticated: true,
        refreshing: false,
        lookupErrors: [],
        uploads: pendingUploadsFromRecovery(rows, server),
      }));
    } catch {
      if (mounted.current && sequence === refreshSequence.current)
        setState((s) => ({
          ...s,
          refreshing: false,
          lookupErrors: [{ kind: "native", cause: desktopRecoveryCopy.lookupFailed }],
        }));
    }
  }, []);
  useEffect(() => {
    mounted.current = true;
    void Promise.resolve().then(refresh);
    const off = bridge().onCommand((command) => {
      if (command === "recovery-changed") void refresh();
      if (command === "revoke") {
        refreshSequence.current++;
        accountEpoch.current++;
        inFlight.current = null;
        setState(initial);
        setOpen(false);
      }
    });
    return () => {
      mounted.current = false;
      off();
    };
  }, [refresh]);
  const error = (key: string, text: string = desktopRecoveryCopy.actionFailed) =>
    setState((s) => ({ ...s, actionErrors: { ...s.actionErrors, [key]: text } }));
  const run = async (command: string, upload: PendingDesktopUpload) => {
    const epoch = accountEpoch.current;
    const current = () => mounted.current && accountEpoch.current === epoch;
    if (command === "recoveryCancel") {
      const cancelling = inFlight.current;
      if (cancelling) cancelling.cancelled = true;
      try {
        await bridge().request(command, { id: upload.recordingId });
      } catch {
        if (cancelling && inFlight.current === cancelling) cancelling.cancelled = false;
        if (current()) error(`native:${upload.recordingId}`);
      }
      return;
    }
    if (command === "recoveryOpenFolder" || command === "recoveryOpenLogs") {
      try {
        await bridge().request(command, { id: upload.recordingId });
      } catch {
        if (current()) error(`native:${upload.recordingId}`);
      }
      return;
    }
    if (inFlight.current) return;
    const key = `native:${upload.recordingId}`;
    const operation = { key, cancelled: false };
    inFlight.current = operation;
    setState((s) => ({
      ...s,
      actionErrors: { ...s.actionErrors, [key]: "" },
      ...(command === "recoveryRestore"
        ? { retryingUploadId: key, retryingUploadStatus: desktopRecoveryCopy.retrying }
        : { exportingUploadId: key }),
    }));
    try {
      const result = (await bridge().request(command, { id: upload.recordingId })) as {
        status: string;
      };
      if (!current()) return;
      if (result.status === "storage-required") error(key, desktopRecoveryCopy.storageRequired);
      else if (result.status === "needs-local-export" || result.status === "stopped")
        error(key, desktopRecoveryCopy.reviewFiles);
      await refresh();
    } catch {
      if (current() && !operation.cancelled) error(key);
    } finally {
      if (inFlight.current === operation) inFlight.current = null;
      if (current())
        setState((s) => ({
          ...s,
          retryingUploadId: s.retryingUploadId === key ? null : s.retryingUploadId,
          retryingUploadStatus: s.retryingUploadId === key ? null : s.retryingUploadStatus,
          exportingUploadId: s.exportingUploadId === key ? null : s.exportingUploadId,
        }));
    }
  };
  if (open)
    return (
      <div className="app app-recorder">
        <RecordingRecoveryPage
          {...state}
          onBack={() => {
            setOpen(false);
            window.requestAnimationFrame(() => trigger.current?.focus());
          }}
          needsStorage={() => false}
          onRefresh={() => void refresh()}
          canRetryUpload={(upload) =>
            upload.kind === "native" &&
            ["resume-available", "check-status", "waiting-storage"].includes(upload.recovery ?? "")
          }
          onRetry={(upload) => void run("recoveryRestore", upload)}
          onExport={(upload) => void run("recoveryExport", upload)}
          onCancelRetry={(upload) => void run("recoveryCancel", upload)}
          onOpenFolder={(upload) => void run("recoveryOpenFolder", upload)}
          onConnectStorage={(upload) =>
            void bridge()
              .request("openStorageSetup")
              .catch(() => error(`native:${upload.recordingId}`))
          }
          onRetryLocalFiles={() => {}}
          onRefreshStorage={() => void refresh()}
          onConnectLocalStorage={() => {}}
          onForgetLocalFile={() => {}}
          onReviewFiles={(key) => {
            const upload = state.uploads.find((item) => `native:${item.recordingId}` === key);
            if (upload) void run("recoveryOpenFolder", upload);
          }}
          onOpenLogs={(key) => {
            const upload = state.uploads.find((item) => `native:${item.recordingId}` === key);
            if (upload) void run("recoveryOpenLogs", upload);
          }}
        />
      </div>
    );
  // Source shouldShowRecordingRecoveryBanner: do not show the recovery entry before the account
  // is confirmed (or when local files exist to recover).
  if (
    !shouldShowRecordingRecoveryBanner("recorder", state.authenticated, state.localFiles.length > 0)
  )
    return children(null);
  return children(
    <RecordingRecovery {...state} triggerRef={trigger} onOpen={() => setOpen(true)} />,
  );
}
