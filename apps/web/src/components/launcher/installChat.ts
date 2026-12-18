import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { hideWorkspaceApp } from "@agent-native/shell";
import type { ScopedThreadRef } from "@t3tools/contracts";
import { flushSync } from "react-dom";
import {
  acquireById,
  activeEditor,
  currentSelection,
  isAppInstalled,
  editors,
  isAppTab,
  revealEditorChat,
  visibleChatEditor,
  type AppAcquireAction,
} from "./library";
import { isExternalNativeApp } from "./nativeExternalClient";
import { localTabPlaced } from "./useLocalTab";

import { claimInstallApp, isInstallThread } from "./installSession";
export {
  startAppInstall,
  isInstallThread,
  claimInstallMod,
  type AppInstall,
} from "./installSession";

export async function acquireFromChat(
  thread: ScopedThreadRef,
  app: string,
  action: AppAcquireAction,
  visible: () => boolean,
) {
  const claim = action === "get" ? claimInstallApp(thread, app) : undefined;
  if (
    !claim &&
    isInstallThread(thread) &&
    (action === "get" ||
      (action === "open" && editors.some((entry) => entry.id === app) && !isAppInstalled(app)))
  )
    return { status: "unavailable" as const };
  if (!claim && !visible()) return { status: "unavailable" as const };
  const result = claim ? await claim(visible) : await acquireById(app, action, visible);
  if (claim && "installed" in result && result.installed && isExternalNativeApp({ id: app })) {
    const { readThreadLayout, rememberAppLaunch, rememberThreadLayout } =
      await import("~/appChatStore");
    const key = scopedThreadKey(thread);
    rememberAppLaunch(key, { editor: app });
    if (!readThreadLayout(key)) rememberThreadLayout(key, { tabs: [], active: null, chat: true });
  }
  if (
    result.status !== "opened" ||
    ("external" in result && result.external) ||
    ("workspace" in result && result.workspace) ||
    isExternalNativeApp({ id: app })
  )
    return result;

  const id = activeEditor();
  const superseded = { ...result, status: "superseded" as const };
  if (!visible()) return { ...superseded, background: true };
  if (!id || (id !== app && id !== `local:${app}`)) return superseded;
  // A full-page launch is hidden on a chat route. Commit the split before checking the guest slot.
  flushSync(() => {
    hideWorkspaceApp();
    revealEditorChat();
  });
  const selection = currentSelection();
  const placed = isAppTab(id) || id === "t3" ? await localTabPlaced(id) : true;
  if (!visible() || selection !== currentSelection()) return { ...superseded, background: true };
  if (visibleChatEditor() !== id) return superseded;
  const pane = document.querySelector(`[data-style-tab="${CSS.escape(id)}"]`);
  if (placed && pane?.clientWidth && pane.clientHeight) return result;
  return "installed" in result && result.installed ? superseded : { status: "failed" as const };
}
