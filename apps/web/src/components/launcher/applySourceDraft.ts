import { msg } from "gt-react";
import { m } from "~/i18n/messages";
import { randomUUID } from "~/lib/utils";
import { toastManager } from "../ui/toast";
import { noteModChanges } from "./library";
import { source } from "./sourceClient";
import { noteSourceSuccess } from "./sourceRecovery";

export async function applySourceDraft(
  id: string,
  workspace: string,
  reviewedPatch: string,
  request = source,
  onFailure?: (error: unknown) => void,
) {
  try {
    const reply = await request({
      action: id === "t3" ? "applyDraft" : "editorApplyDraft",
      id,
      workspace,
      reviewedPatch,
    });
    if (!reply.applied) throw new Error("The change was not applied.");
  } catch (error) {
    onFailure?.(error);
    toastManager.add({
      type: "error",
      title: m(
        msg("Could not build this preview. Check your changes with your agent and try again."),
      ),
    });
    return;
  }
  // Preserve live documents and conversations. The existing reopen notice names affected tabs.
  const changeId = randomUUID();
  noteSourceSuccess(id, workspace, changeId);
  noteModChanges([{ appId: id, id: changeId }]);
  window.dispatchEvent(new Event("launcher-source-updated"));
  toastManager.add({ type: "success", title: m(msg("Saved")) });
  return changeId;
}
