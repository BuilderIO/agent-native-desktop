import { requestGuestFrameFocus } from "@agent-native/shell/workspaceAppFocus";
import type { AnyRouter } from "@tanstack/react-router";
import { useComposerDraftStore } from "~/composerDraftStore";
import { readThreadLayout } from "~/appChatStore";
import {
  threadSelection,
  showThreadTab,
  useLauncherThreads,
  visitThreadTabs,
} from "~/launcherThreadTabs";
import { resolveAppShortcutThread } from "~/lib/appShortcutThread";
import { readThreadShells } from "~/state/entities";
import { readPrimaryEnvironmentId } from "~/state/environments";
import { buildThreadRouteParams } from "~/threadRoutes";
import { launchTab } from "./appThread";
import { msg } from "gt-react";
import { requestConfirmDialog } from "~/confirmDialog";
import { m } from "~/i18n/messages";
import { refreshPhotoCraft } from "./editorDirty";
import { hasPendingGets } from "./reviewedGetQueue";
import { toastManager } from "../ui/toast";
import { figcraftSaved } from "./FigcraftTabs";
import {
  activeEditor,
  visibleChatEditor,
  visibleSourceWorkspace,
  setEditor,
  acquire,
  closeAppTab,
  closeEditor,
  editors,
  isAppTab,
  liveTab,
  restoreEditorTab,
  tabGeneration,
} from "./library";

export async function confirmEditorReopen(
  id: string,
  name: string,
  current: () => boolean = () => true,
) {
  if (id === "figcraft" && (await figcraftSaved())) return current();
  return (
    current() &&
    requestConfirmDialog(
      m(msg`Reopen ${{ name }}? Save your work first. Unsaved changes may be lost.`),
      { variant: "destructive" },
    )
  );
}

/**
 * Reopen an editor to apply its mods and return to its chat; a photo copy never reopens.
 * Ask first unless the editor reports every document saved.
 * `required` names the reviewed change needing the reopen ("" for none), read again after asking.
 */
export async function reopenEditor(
  id: string,
  name: string,
  router: AnyRouter,
  required: () => string = () => "",
  fromChat = false,
) {
  const tab = liveTab(id);
  if (id.startsWith("photo-copy-") || !tab) return;
  const owner = threadSelection.current;
  const opened = tabGeneration(id);
  const reason = required();
  const mods = tab.pendingMods;
  if (!reason && !mods?.size) return;
  if (id === "photocraft" && document.querySelector('iframe[data-editor-id="photocraft"]')) {
    const current = () =>
      tabGeneration(id) === opened &&
      liveTab(id)?.pendingMods === mods &&
      required() === reason &&
      !hasPendingGets(id) &&
      (!fromChat || (threadSelection.current === owner && visibleChatEditor() === id));
    if (!(await refreshPhotoCraft(current)) && current()) {
      toastManager.add({
        type: "warning",
        title: name,
        description: m(msg("Still open with the old version. Save your work, then reload.")),
      });
    }
    return;
  }
  if (!fromChat) requestGuestFrameFocus(id);
  const skippedConfirm = id === "figcraft" && (await figcraftSaved());
  if (!skippedConfirm) {
    if (
      !(await requestConfirmDialog(
        m(msg`Reopen ${{ name }}? Save your work first. Unsaved changes may be lost.`),
        { variant: "destructive" },
      ))
    )
      return;
    if (!fromChat) requestGuestFrameFocus(id);
  }
  // While the dialog was open the change may have been undone or changed, or the tab closed or
  // reopened: what was confirmed no longer applies.
  const current = liveTab(id);
  if (
    !current ||
    (id === "photocraft" && document.querySelector('iframe[data-editor-id="photocraft"]')) ||
    tabGeneration(id) !== opened ||
    current.pendingMods !== mods ||
    required() !== reason
  )
    return;
  if (fromChat) {
    if (!owner || threadSelection.current !== owner || visibleChatEditor() !== id) return;
    const workspace = visibleSourceWorkspace();
    if (isAppTab(id)) {
      if (!(await closeAppTab(id, { force: true }))) return;
    } else {
      closeEditor(id);
    }
    await acquire(tab.app, "open");
    if (threadSelection.current === owner && liveTab(id) && activeEditor() === id)
      setEditor(id, true, workspace ? { source: workspace } : null);
    return;
  }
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
  if (isAppTab(id)) {
    if (!(await closeAppTab(id, { force: true }))) return;
  } else {
    closeEditor(id);
  }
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
