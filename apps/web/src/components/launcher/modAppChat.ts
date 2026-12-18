import { applyWorkspaceAppMode, selectedWorkspaceAppKey } from "@agent-native/shell";
import { parseScopedThreadKey, scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { ScopedThreadRef } from "@t3tools/contracts";
import type { AnyRouter } from "@tanstack/react-router";
import { addAgentChatTab, chatTabsFor, useChatSidebarTabs } from "~/chatSidebarTabs";
import { readThreadLayout, rememberThreadApp } from "~/appChatStore";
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
import { activeEditor, revealEditorChat, visibleChatEditor } from "./library";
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

export async function openModChat(
  router: AnyRouter,
  ref: ScopedThreadRef,
  chatOnly = false,
): Promise<void> {
  const shell = readThreadShell(ref);
  if (shell && !isLiveAppChat(shell)) return;
  const key = scopedThreadKey(ref);
  if (chatOnly && threadSelection.shortcut) return;
  // On a cold open the router would otherwise restore the saved collapsed sidebar.
  const layout = useLauncherThreads.getState().get(key) ?? readThreadLayout(key);
  const tab = layout?.active;
  const showingEditor = tab?.startsWith("editor:") && tab === `editor:${activeEditor()}`;
  if (layout && !layout.chat) visitThreadTabs(key, { ...layout, chat: true });
  if (chatOnly && !showingEditor) {
    // Keep a matching open guest on screen. Restoring a different saved
    // editor here could launch an external app and take focus from Desktop.
    threadSelection.shortcut = key;
    try {
      await router.navigate({
        to: "/$environmentId/$threadId",
        params: buildThreadRouteParams(ref),
      });
    } finally {
      if (threadSelection.shortcut === key) threadSelection.shortcut = null;
    }
  } else if (threadSelection.current === key) {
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
  if (!chatOnly) focusComposerOnceVisible(() => threadSelection.current === key);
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
