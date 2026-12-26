import { applyWorkspaceAppMode, selectedWorkspaceAppKey } from "@agent-native/shell";
import { parseScopedThreadKey, scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { AnyRouter } from "@tanstack/react-router";
import { addAgentChatTab, chatTabsFor, useChatSidebarTabs } from "~/chatSidebarTabs";
import { readAppLaunch, readThreadLayout, rememberThreadApp } from "~/appChatStore";
import { useComposerDraftStore, type DraftId } from "~/composerDraftStore";
import {
  showThreadTab,
  threadSelection,
  useLauncherThreads,
  visitThreadTabs,
} from "~/launcherThreadTabs";
import { isLiveAppChat } from "~/lib/appChat.logic";
import { focusComposerOnceVisible } from "~/lib/focusComposerOnceVisible";
import { readThreadShell } from "~/state/entities";
import { readPrimaryEnvironmentId } from "~/state/environments";
import { buildThreadRouteParams } from "~/threadRoutes";
import { modContext } from "~/lib/appViewContext";
import { withRecoveryBrief } from "./sourceRecovery";
import {
  activeEditor,
  isAppInstalled,
  restoreEditorTab,
  revealEditorChat,
  visibleChatEditor,
} from "./library";
import { isExternalNativeApp } from "./nativeExternalClient";
import { restoreThreadTab } from "./ThreadTabs";

function draftFor(ref: ScopedThreadRef) {
  const drafts = useComposerDraftStore.getState();
  const draftId = drafts.getDraftIdByRef(ref);
  return draftId && !drafts.getDraftSession(draftId)?.promotedTo ? draftId : null;
}

/** Capture the owning route at the click, including a collapsed chat. Never guess from Recents. */
export function currentModAppChat(
  appId: string,
): { ref: ScopedThreadRef; draftId?: DraftId } | null {
  const key = threadSelection.current;
  if (
    !key ||
    activeEditor() !== appId ||
    useLauncherThreads.getState().get(key)?.active !== `editor:${appId}`
  )
    return null;
  const ref = parseScopedThreadKey(key);
  if (!ref || ref.environmentId !== readPrimaryEnvironmentId()) return null;
  const draftId = draftFor(ref);
  if (draftId) return { ref, draftId };
  const shell = readThreadShell(ref);
  return shell && !isLiveAppChat(shell) ? null : { ref };
}

export function reviewModFix(
  id: string,
  ref: ScopedThreadRef,
  prompt: string,
  brief?: () => string,
) {
  const current = () =>
    visibleChatEditor() === id && threadSelection.current === scopedThreadKey(ref);
  if (!current()) return;
  const store = useComposerDraftStore.getState();
  const draft = store.getComposerDraft(ref)?.prompt ?? "";
  if (!draft.includes(prompt)) {
    store.setPrompt(ref, withRecoveryBrief(draft, prompt));
    if (brief)
      store.addAppViewContexts(ref, [modContext(prompt, brief())], { insertAtCaret: false });
  }
  focusComposerOnceVisible(current);
}

function restoreProgressTab(key: string, id: string) {
  if (
    !isExternalNativeApp({ id }) ||
    !isAppInstalled(id) ||
    activeEditor() ||
    selectedWorkspaceAppKey()
  )
    return;
  const launch = readAppLaunch(key);
  const saved = readThreadLayout(key);
  const layout = useLauncherThreads.getState().get(key) ?? saved;
  const tab = `editor:${id}` as const;
  if (
    launch &&
    "editor" in launch &&
    launch.editor === id &&
    !saved?.closed &&
    layout?.active === tab &&
    !layout.hiddenTab &&
    layout.tabs.includes(tab)
  )
    restoreEditorTab(id, true);
}

// A sidebar click normally restores the saved layout, including a hidden chat.
// For an approval in an app, reveal the conversation even on the current route.
export function openAppApproval(router: AnyRouter, ref: ScopedThreadRef) {
  const shell = readThreadShell(ref);
  if (!shell?.hasPendingApprovals || !isLiveAppChat(shell)) return;
  const key = scopedThreadKey(ref);
  const layout = useLauncherThreads.getState().get(key) ?? readThreadLayout(key);
  if (layout?.active?.startsWith("editor:")) return openModChat(router, ref);
}

export async function openModChat(
  router: AnyRouter,
  ref: ScopedThreadRef,
  progress?: { progressFor: string },
): Promise<void> {
  const shell = readThreadShell(ref);
  if (shell && !isLiveAppChat(shell)) return;
  const key = scopedThreadKey(ref);
  if (progress && (threadSelection.shortcut || readThreadLayout(key)?.closed)) return;
  // On a cold open the router would otherwise restore the saved collapsed sidebar.
  const layout = useLauncherThreads.getState().get(key) ?? readThreadLayout(key);
  const tab = layout?.active;
  const showingEditor = tab?.startsWith("editor:") && tab === `editor:${activeEditor()}`;
  if (layout && !layout.chat) visitThreadTabs(key, { ...layout, chat: true });
  if (progress && (!showingEditor || tab !== `editor:${progress.progressFor}`)) {
    // Suppress normal route restoration. Only a saved external app's passive
    // controls can be restored without opening a guest or activating a window.
    threadSelection.shortcut = key;
    try {
      await router.navigate({
        to: "/$environmentId/$threadId",
        params: buildThreadRouteParams(ref),
      });
      if (
        threadSelection.shortcut === key &&
        threadSelection.current === key &&
        readPrimaryEnvironmentId() === ref.environmentId
      )
        restoreProgressTab(key, progress.progressFor);
    } finally {
      if (threadSelection.shortcut === key) threadSelection.shortcut = null;
    }
    return;
  }
  if (threadSelection.current === key) {
    // Navigating to the same route skips the launcher's tab restoration.
    if (showingEditor) revealEditorChat();
    else if (tab) restoreThreadTab(key, tab, true);
  } else {
    if (
      showingEditor &&
      chatTabsFor(useChatSidebarTabs.getState().groups, threadSelection.current).includes(key)
    )
      revealEditorChat();
    const draftId = draftFor(ref);
    if (draftId) await router.navigate({ to: "/draft/$draftId", params: { draftId } });
    else
      await router.navigate({
        to: "/$environmentId/$threadId",
        params: buildThreadRouteParams(ref),
      });
  }
  if (!progress) focusComposerOnceVisible(() => threadSelection.current === key);
}

/** A mention from a canvas opens its conversation beside that canvas, never behind it. */
export async function showEditorMention(router: AnyRouter, ref: ScopedThreadRef): Promise<void> {
  const editor = activeEditor();
  if (!editor) return;
  const key = scopedThreadKey(ref);
  const saved = readThreadLayout(key);
  if (saved && !useLauncherThreads.getState().has(key)) visitThreadTabs(key, saved);
  // A mention can arrive before the source chat has a saved strip. Bind the live editor
  // to the destination before navigating, even when no strip could be copied.
  addAgentChatTab(ref);
  showThreadTab(key, `editor:${editor}`, true);
  revealEditorChat();
  await openModChat(router, ref).catch(() => {});
}

/**
 * One path for every app that can tag a local assistant. The mention thread is keyed by app and
 * comment thread on the server, so a reply stays in its chat and a new comment opens a new one.
 * Show that chat beside the app the person is looking at so the run is visible and repliable.
 */
export async function showAppMention(
  router: AnyRouter,
  appKey: string,
  ref: ScopedThreadRef,
): Promise<void> {
  if (appKey.startsWith("editor:")) {
    if (appKey === "editor:" + activeEditor()) await showEditorMention(router, ref);
    return;
  }
  rememberThreadApp(scopedThreadKey(ref), appKey);
  if (readPrimaryEnvironmentId() !== ref.environmentId || selectedWorkspaceAppKey() !== appKey)
    return;
  applyWorkspaceAppMode("panel");
  addAgentChatTab(ref);
  await openModChat(router, ref).catch(() => {});
}
