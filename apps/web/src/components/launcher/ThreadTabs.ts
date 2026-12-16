import {
  applyWorkspaceAppMode,
  hideWorkspaceApp,
  openWorkspaceApp,
  reportWorkspaceAppError,
  selectedWorkspaceAppKey,
  shellAppKey,
  workspaceAppEntries,
} from "@agent-native/shell";
import { msg } from "gt-react";
import { m } from "~/i18n/messages";
import { useLauncherThreads, type LauncherTabKey } from "~/launcherThreadTabs";
import { restoreEditorTab, setEditor } from "./library";

/** Switch visibility only. An app the user left open can still have unsaved work. */
export function restoreThreadTab(
  key: string,
  tab: LauncherTabKey | null,
  chat: boolean,
  hiddenTab?: LauncherTabKey,
) {
  const workspace = selectedWorkspaceAppKey();
  if (tab?.startsWith("workspace:")) {
    const entry = workspaceAppEntries().find((app) => "workspace:" + shellAppKey(app) === tab);
    if (entry) {
      setEditor(null);
      const mode = chat ? "panel" : "fullPage";
      if (workspace === shellAppKey(entry)) applyWorkspaceAppMode(mode);
      else {
        hideWorkspaceApp();
        void openWorkspaceApp(entry, mode, {
          persist: false,
          canCommit: () => useLauncherThreads.getState().get(key)?.active === tab,
        }).catch(() =>
          reportWorkspaceAppError(m(msg("Could not open {name}.", { name: entry.displayName }))),
        );
      }
      return;
    }
  }
  hideWorkspaceApp();
  if (tab?.startsWith("editor:")) {
    restoreEditorTab(tab.slice("editor:".length), chat);
  } else if (hiddenTab?.startsWith("editor:")) {
    restoreEditorTab(hiddenTab.slice("editor:".length), true, true);
  } else setEditor(null);
}
