import type { AnyRouter } from "@tanstack/react-router";
import { useComposerDraftStore } from "~/composerDraftStore";
import { readThreadLayout } from "~/appChatStore";
import { showThreadTab, useLauncherThreads, visitThreadTabs } from "~/launcherThreadTabs";
import { resolveAppShortcutThread } from "~/lib/appShortcutThread";
import { readThreadShells } from "~/state/entities";
import { readPrimaryEnvironmentId } from "~/state/environments";
import { buildThreadRouteParams } from "~/threadRoutes";
import { launchTab } from "./appThread";
import { msg } from "gt-react";
import { requestConfirmDialog } from "~/confirmDialog";
import { m } from "~/i18n/messages";
import { figcraftSaved } from "./FigcraftTabs";
import { acquire, closeEditor, editors, liveTab, restoreEditorTab } from "./library";

/**
 * Close and reopen an editor to apply its mods, then return to the chat it was already in.
 * Reopening from the Store alone would land on Home, which starts a new thread.
 * Unless the editor reports every document saved, ask first, as closing its tab does.
 * A photo copy holds its only image in memory, so it never reopens.
 */
export async function reopenEditor(id: string, name: string, router: AnyRouter, required = false) {
  if (id.startsWith("photo-copy-") || !liveTab(id)) return;
  if (
    !(id === "figcraft" && figcraftSaved()) &&
    !(await requestConfirmDialog(
      m(msg("Reopen {name}? Save your work first. Unsaved changes may be lost."), { name }),
      { variant: "destructive" },
    ))
  )
    return;
  // The change may have been undone, or the tab closed, while the dialog was open.
  const tab = liveTab(id);
  if (!tab || !(required || tab.pendingMods?.size)) return;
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
  const app = editors.find((entry) => entry.id === id);
  // With no chat to return to, open it as an ordinary Open: no side chat, so Home starts its
  // first chat. A restore always shows the side chat, which keeps Home from starting one.
  if (match) void restoreEditorTab(id, true);
  else if (app) void acquire(app, "open");
  else void restoreEditorTab(id, false);
  if (!match) return;
  // A saved strip with no live entry must come back whole before this tab is activated.
  const saved = readThreadLayout(match.key);
  if (saved && !useLauncherThreads.getState().has(match.key)) visitThreadTabs(match.key, saved);
  showThreadTab(match.key, `editor:${id}`, true, name);
  if (match.target.kind === "server")
    await router.navigate({
      to: "/$environmentId/$threadId",
      params: buildThreadRouteParams(match.target.threadRef),
    });
  else await router.navigate({ to: "/draft/$draftId", params: { draftId: match.target.draftId } });
}
