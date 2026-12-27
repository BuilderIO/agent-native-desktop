import { useGT } from "gt-react";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { isAbsolutePath } from "@t3tools/shared/path";
import { useRouter } from "@tanstack/react-router";
import { newMessageId } from "~/lib/utils";
import { toastManager } from "../ui/toast";
import { rememberSourceDraft, type SourceDigest } from "./sourceTurn";
import { showThreadTab } from "~/launcherThreadTabs";
import { appViewContextForSend } from "~/lib/appViewContext";
import { activeEditor, revealEditorChat, setEditor, visibleChatEditor } from "./library";
import { liveAppStateForSend } from "./liveAppState";
import { startBoundSourceTurn, type SourceChatTarget } from "./sourceAgent";
import { useAdaptationHost } from "./useAdaptationHost";

type PreparedChat = SourceChatTarget & {
  appId: string;
  workspace: string;
  title: string;
  prompt: string;
  listing?: "create" | "refine" | undefined;
  isCurrent: () => boolean;
  // The caller's clean read from just before sending, so a busy checkout cannot lose it.
  baseline?: SourceDigest;
};

const starting = new Set<string>();

export function usePreparedSourceChat() {
  const gt = useGT();
  const host = useAdaptationHost(null);
  const router = useRouter();
  return async (request: PreparedChat) => {
    const { appId, workspace, title, prompt, isCurrent, ref, baseline } = request;
    const location = router.state.location.href;
    const current = () =>
      router.state.location.href === location && activeEditor() === appId && isCurrent();
    const ensureCurrent = () => {
      if (!current()) throw new Error("The active chat changed.");
    };
    ensureCurrent();
    if (!isAbsolutePath(workspace) || !prompt.trim()) throw new Error("Invalid source request.");
    const key = scopedThreadKey(ref);
    const appState = await liveAppStateForSend(appId, ref.threadId);
    ensureCurrent();
    if (starting.has(key)) throw new Error("A source request is already starting.");
    const view = appViewContextForSend(prompt, null, workspace, new Set(), {
      editor: { id: appId, name: title, source: true, modWorkspace: true },
      appState,
    });
    if (
      !view ||
      !view.record.payload ||
      typeof view.record.payload !== "object" ||
      !("note" in view.record.payload)
    )
      throw new Error("Could not attach the app context.");
    const record = {
      ...view.record,
      payload: {
        ...view.record.payload,
        note:
          (request.listing
            ? "Call app_open_publish_mod first to check the listing and again after edits to validate and open the preview. Read .agent-native-mod-guide.md and use its saved history. Work only on the local listing. Do not build or apply source changes." +
              (request.listing === "refine"
                ? " Refine the current listing in .agent-native-proposal/. Preserve the selected patch and entries. Change only requested details or promo images."
                : " Prepare a listing in .agent-native-proposal/ for just the saved change requested in this chat. Ask if the scope is ambiguous. Write a concrete title, a specific compelling 2-3 sentence description, a distinct non-generic emoji icon (never 🖌️) and two real legible before/result promo images.") +
              " Show only the selected change in real representative screenshots with synthetic data (no fake images or drawn mockups), never a live dashboard. Summarize the preview for confirmation. Do not change the app, commit, submit, upload or publish. Only the user can export a ZIP or publish this listing."
            : view.record.payload.note) +
          " Work only inside the prepared source folder " +
          JSON.stringify(workspace) +
          ". Use absolute paths. Never edit the chat's current directory.",
      },
    };
    starting.add(key);
    const context = { version: 1 as const, records: [record], appChat: true };
    const messageId = newMessageId();
    await rememberSourceDraft(
      workspace,
      messageId,
      appId,
      baseline,
      ref.threadId,
      !!request.listing,
    )
      .then(async (close) => {
        try {
          ensureCurrent();
          await startBoundSourceTurn(
            host,
            request,
            title,
            prompt + "\n\n" + view.reference,
            context,
            messageId,
          );
        } catch (error) {
          close?.();
          throw error;
        }
      })
      .finally(() => starting.delete(key));
    try {
      if (current()) {
        showThreadTab(key, `editor:${appId}`, true, title);
        // Only this message targets source. Keep follow-up drawing and selection tools active.
        if (request.listing) revealEditorChat();
        else if (visibleChatEditor() !== appId) setEditor(appId, true);
      }
    } catch {
      toastManager.add({
        type: "error",
        title: gt`Could not open the editing chat`,
      });
    }
    return ref;
  };
}
