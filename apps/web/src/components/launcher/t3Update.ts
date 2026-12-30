import { T3_APP_NAME } from "@agent-native/shell/appNames";
import type { AppManageResult } from "@t3tools/contracts/agentNativeApps";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { msg } from "gt-react";
import { requestConfirmDialog } from "~/confirmDialog";
import { m } from "~/i18n/messages";
import { applyMac } from "./macUpdate";
import { runBackgroundAction } from "./backgroundAction";
import { didReloadT3 } from "./library";
import { beginReplay } from "./ModActivity";
import { modJobStore } from "./modJobs";
import { source, type SourceStatus } from "./sourceClient";

export type T3UpdateOutcome =
  | { readonly declined: true }
  | {
      readonly declined: false;
      readonly failed: boolean;
      readonly status?: Partial<SourceStatus> & { applied?: boolean };
    };

const messages = {
  busy: "A change or build is in progress. Keep the current edition.",
  failed:
    "The requested edition could not be verified. Inspect saved changes and the installed version.",
  cancelled: "Setup was declined. Do not retry.",
  ready: "Verified the saved edition.",
  reopen: "The saved edition was updated. The running guest still needs to reopen when idle.",
};
type Result = typeof AppManageResult.Type;
type Mode = "confirmed" | "automatic" | "mac";

async function applyT3(automatic: boolean, signal: AbortSignal): Promise<T3UpdateOutcome> {
  try {
    const prior = await source({ action: "status" });
    if (signal.aborted || prior.preview || prior.previewing || prior.building || prior.updating)
      return { declined: false, failed: true, status: prior };
    const next = await source(
      automatic ? { action: "upgrade", background: true } : { action: "upgrade" },
    );
    if (next.setupIssue === "cancelled") return { declined: true };
    const failed =
      !!next.setupIssue ||
      !!next.updatePending ||
      !!next.updating ||
      !!next.updateError ||
      next.applied === false ||
      (prior.saved && !next.saved) ||
      (!next.activeVersion && !next.applied && next.updatePending !== false);
    if (!automatic && !failed && !next.reopenRequired) didReloadT3();
    window.dispatchEvent(new Event("launcher-source-updated"));
    return { declined: false, failed, status: next };
  } catch {
    return { declined: false, failed: true };
  }
}

export async function requestT3Update(mode: Mode, onMacThread?: () => void) {
  const mac = mode === "mac";
  let bound = false;
  const result = await runBackgroundAction({
    appId: "t3",
    action: "update",
    modId: mac ? "mac" : undefined,
    title: mac ? m(msg("Update Mac app")) : m(msg`Update ${{ name: T3_APP_NAME }}`),
    retryable: mode !== "automatic",
    onThread(thread) {
      if (mac) return onMacThread?.();
      bound = true;
      beginReplay(thread);
    },
    async execute(signal): Promise<Result> {
      if (mac) return applyMac(signal);
      const outcome = await applyT3(mode === "automatic", signal);
      if (outcome.declined) return { status: "declined", message: messages.cancelled };
      const status = outcome.status;
      if (status?.preview || status?.previewing || status?.building || status?.updating)
        return { status: "busy", message: messages.busy };
      if (outcome.failed || !status)
        return {
          status: "failed",
          message: status?.setupError || status?.updateError || messages.failed,
        };
      return {
        status: "ok",
        message: status.reopenRequired ? messages.reopen : messages.ready,
        updateReady: !!status.reopenRequired,
        ...(status.activeVersion && { version: status.activeVersion }),
      };
    },
  });
  if (bound)
    modJobStore.finishT3Update(
      result.status === "ok" ? "succeeded" : result.status === "declined" ? "cancelled" : "failed",
    );
  return result;
}

// A direct chat command already has an agent and must never launch another one.
export async function runT3Update(
  confirmText: string,
  thread?: ScopedThreadRef,
): Promise<T3UpdateOutcome> {
  if (!(await requestConfirmDialog(confirmText))) return { declined: true };
  if (thread) beginReplay(thread);
  const outcome = await applyT3(false, new AbortController().signal);
  if (thread)
    modJobStore.finishT3Update(
      outcome.declined ? "cancelled" : outcome.failed ? "failed" : "succeeded",
    );
  return outcome;
}
