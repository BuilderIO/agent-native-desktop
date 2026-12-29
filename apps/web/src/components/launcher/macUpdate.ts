import type { AppManageResult } from "@t3tools/contracts/agentNativeApps";
import { source } from "./sourceClient";
const messages = {
  missing: "The custom Mac app is not installed. Do not install it without permission.",
  queued: "The Mac app will update when its work is idle.",
  busy: "A change is already in progress.",
  ready: "Verified the installed Mac app.",
  failed:
    "The installed Mac app is still older than the saved edition or its version could not be verified.",
};
export async function applyMac(signal?: AbortSignal): Promise<typeof AppManageResult.Type> {
  const current = await source({ action: "standaloneStatus" });
  if (!current.enabled)
    return { status: "unavailable", installed: false, message: messages.missing };
  if (signal?.aborted || current.reopenBlocked) return { status: "busy", message: messages.busy };
  if (current.updatePending) {
    const updated = await source({ action: "standaloneOpen", background: true });
    if (updated.reopenBlocked)
      return { status: "busy", reopenBlocked: true, message: messages.queued };
  }
  const after =
    current.updatePending === false ? current : await source({ action: "standaloneStatus" });
  return after.enabled && after.updatePending === false && !after.reopenBlocked
    ? { status: "ok", installed: true, updateAvailable: false, message: messages.ready }
    : {
        status: "failed",
        installed: !!after.enabled,
        updateAvailable: !!after.updatePending,
        message: messages.failed,
      };
}
