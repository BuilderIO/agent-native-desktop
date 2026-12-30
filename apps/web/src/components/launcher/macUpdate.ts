import type { AppManageResult } from "@t3tools/contracts/agentNativeApps";
import { formatLauncherError } from "./launcherError";
import { source } from "./sourceClient";
const messages = {
  missing: "The custom Mac app is not installed.",
  queued: "The Mac app will update when its work is idle.",
  busy: "A change is already in progress.",
  ready: "Verified the installed Mac app.",
  failed:
    "The installed Mac app is still older than the saved edition or its version could not be verified.",
};
const queued = { status: "busy", reopenBlocked: true, message: messages.queued } as const;

export async function applyMac(signal?: AbortSignal): Promise<typeof AppManageResult.Type> {
  try {
    return await syncMac(signal);
  } catch (cause) {
    const detail = formatLauncherError(cause, "");
    return {
      status: "failed",
      message:
        detail && !/[\r\n/]/.test(detail) && !detail.startsWith("Command failed:")
          ? detail
          : messages.failed,
    };
  }
}

async function syncMac(signal?: AbortSignal): Promise<typeof AppManageResult.Type> {
  const current = await source({ action: "standaloneStatus" });
  if (!current.enabled)
    return { status: "unavailable", installed: false, message: messages.missing };
  if (signal?.aborted) return { status: "busy", message: messages.busy };
  if (current.reopenBlocked) return queued;
  if (current.updatePending) {
    const updated = await source({ action: "standaloneOpen", background: true });
    if (updated.reopenBlocked) return queued;
  }
  const after =
    current.updatePending === false ? current : await source({ action: "standaloneStatus" });
  if (after.reopenBlocked) return queued;
  return after.enabled && after.updatePending === false
    ? { status: "ok", installed: true, updateAvailable: false, message: messages.ready }
    : {
        status: "failed",
        installed: !!after.enabled,
        updateAvailable: !!after.updatePending,
        message: messages.failed,
      };
}
