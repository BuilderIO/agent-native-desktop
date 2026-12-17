import type { AnyRouter } from "@tanstack/react-router";
import { useComposerDraftStore } from "~/composerDraftStore";
import { showThreadTab, useLauncherThreads } from "~/launcherThreadTabs";
import { resolveAppShortcutThread } from "~/lib/appShortcutThread";
import { readThreadShells } from "~/state/entities";
import { readPrimaryEnvironmentId } from "~/state/environments";
import { buildThreadRouteParams } from "~/threadRoutes";
import { launchTab } from "./appThread";
import { closeEditor, restoreEditorTab } from "./library";

/**
 * Close and reopen an editor to apply its mods, then return to the chat it was already in.
 * Reopening from the Store alone would land on Home, which starts a new thread.
 */
export async function reopenEditor(id: string, name: string, router: AnyRouter) {
  const environmentId = readPrimaryEnvironmentId();
  const match = environmentId
    ? resolveAppShortcutThread({
        source: "launcher",
        environmentId,
        appKey: id,
        editor: true,
        threads: readThreadShells(),
        drafts: useComposerDraftStore.getState().draftThreadsByThreadKey,
        launcherThreads: useLauncherThreads.getState(),
        launchTab,
      })
    : null;
  closeEditor(id);
  void restoreEditorTab(id, true);
  if (!match) return;
  showThreadTab(match.key, `editor:${id}`, true, name);
  if (match.target.kind === "server")
    await router.navigate({
      to: "/$environmentId/$threadId",
      params: buildThreadRouteParams(match.target.threadRef),
    });
  else await router.navigate({ to: "/draft/$draftId", params: { draftId: match.target.draftId } });
}
