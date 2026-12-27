import { isSourceEditableEditor } from "@agent-native/shell/editorSources";
import { mailCraftQuitMessage, mailCraftBlocked } from "./launcherError";
import { source, hasSource } from "./sourceClient";
import type { AppManageRequest, AppManageResult } from "@t3tools/contracts/agentNativeApps";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import {
  applyPackageChange,
  confirmPackageRestore,
  editors,
  isAppInstalled,
  noteModChanges,
  packageHistory,
} from "./library";

const messages = {
  unavailable: "No matching installed package or retained version.",
  declined: "Restore declined. Do not retry.",
  read: "Verified the current installed version.",
  blocked: "Check the saved edits before switching versions.",
};
export async function installedAction(
  id: string,
  action: typeof AppManageRequest.Type.action,
  signal: AbortSignal,
  thread: ScopedThreadRef,
  current: () => boolean,
): Promise<typeof AppManageResult.Type> {
  const app = editors.find((item) => item.id === id);
  const unavailable = { status: "unavailable", message: messages.unavailable } as const;
  if (!app || !isAppInstalled(id)) return unavailable;
  if (action === "uninstall") {
    const [{ canUninstall, uninstallApp }, { removalResult }] = await Promise.all([
      import("./uninstall"),
      import("./removalRecovery"),
    ]);
    const currentChat = () => !signal.aborted && current();
    if (!currentChat() || !canUninstall(app, isAppInstalled(id))) return unavailable;
    const status = await uninstallApp(app, currentChat);
    return { ...removalResult(status), ...(status === "ok" ? { installed: false } : {}) };
  }
  if (action === "update") {
    if (id === "t3")
      return (await import("./manageApp")).manageApp({ target: "t3", action, thread });
    if (hasSource && isSourceEditableEditor(id)) {
      const status = await source({ action: "editorStatus", id });
      if (status.updatePending) return applyEditorUpdate(id, signal);
    }
    return applyPackageChange(app, signal);
  }
  if (action !== "status" && action !== "restore") return unavailable;
  const history = await packageHistory(app).catch(() => null);
  if (!history) return unavailable;
  const { version, previousVersion, previousSha256, sourceVersion } = history;
  const sameVersion = previousVersion === version;
  if (action === "status")
    return {
      status: "ok",
      installed: true,
      version,
      message: previousVersion
        ? sameVersion
          ? "Available to restore: previous " + previousVersion
          : "Available to restore: " + previousVersion
        : history.mismatch || history.rollbackBlockedReason
          ? messages.blocked
          : messages.read,
    };
  if (!previousVersion) return unavailable;
  if (!(await confirmPackageRestore(app, previousVersion, sourceVersion, sameVersion)))
    return { status: "declined", message: messages.declined };
  return applyPackageChange(app, signal, {
    version: previousVersion,
    sha256: previousSha256,
    sourceVersion,
  });
}

const editionMessages = {
  edited: "Keep or discard the current changes before updating. Do not overwrite edits.",
  failed:
    "The saved edition was not verified. Inspect the current version and changes before retrying.",
  conflict:
    "Could not merge saved edits. Inspect the conflicting changes and preserve the working edition.",
  declined: "Setup declined. Do not retry.",
  ready: "Verified the installed source edition.",
};
export async function applyEditorUpdate(
  id: string,
  signal: AbortSignal,
): Promise<typeof AppManageResult.Type> {
  try {
    const current = await source({ action: "editorStatus", id });
    if (
      signal.aborted ||
      current.building ||
      current.preview ||
      current.previewing ||
      !current.updatePending
    )
      return { status: "busy", message: editionMessages.edited };
    const changes = await source({ action: "editorCheckpoints", id });
    if (signal.aborted || changes.dirty !== false)
      return { status: "busy", message: editionMessages.edited };
    const reply = await source({ action: "editorUpgrade", id });
    if (id === "mailcraft" && reply.setupError === mailCraftQuitMessage())
      return { status: "failed", message: reply.setupError };
    if (reply.setupIssue === "cancelled")
      return { status: "declined", message: editionMessages.declined };
    const after = await source({ action: "editorStatus", id });
    if (
      reply.setupIssue ||
      !after.prepared ||
      (current.saved && !after.saved) ||
      after.updatePending ||
      after.building ||
      after.previewing ||
      !after.activeVersion ||
      after.activeVersion !== current.version
    )
      return { status: "failed", message: editionMessages.failed };
    if (editors.some((app) => app.id === id && app.web))
      noteModChanges([{ appId: id, id: "source-edition", update: true }]);
    return {
      status: "ok",
      message: editionMessages.ready,
      installed: true,
      version: after.activeVersion,
    };
  } catch (cause) {
    if (mailCraftBlocked(id, cause)) return { status: "failed", message: mailCraftQuitMessage() };
    return {
      status: "failed",
      message:
        cause instanceof Error && /merge saved|conflict/i.test(cause.message)
          ? editionMessages.conflict
          : editionMessages.failed,
    };
  }
}
