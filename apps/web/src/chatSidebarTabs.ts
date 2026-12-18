import type { EnvironmentId, ScopedThreadRef, ThreadId } from "@t3tools/contracts";
import { parseScopedThreadKey, scopedThreadKey } from "@t3tools/client-runtime/environment";
import { layoutStorage } from "@agent-native/shell/layoutPreferences";
import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";
import { appLaunchTab, readAppLaunch, rememberAppLaunch } from "./appChatStore";
import { useComposerDraftStore } from "./composerDraftStore";
import {
  copyTabsForNewChat,
  threadSelection,
  useLauncherThreads,
  visitThreadTabs,
} from "./launcherThreadTabs";

type ChatSidebarTabsState = {
  /** Chats open as tabs in one sidebar, in order, keyed by the first chat's thread key. */
  readonly groups: Readonly<Record<string, readonly string[]>>;
  /** Chats hidden from Recent. The first tab represents its strip in the list. */
  readonly sideChats: Readonly<Record<string, true>>;
};

export const useChatSidebarTabs = create<ChatSidebarTabsState>()(
  persist<ChatSidebarTabsState, [], [], ChatSidebarTabsState>(
    () => ({ groups: {}, sideChats: {} }),
    {
      name: "agent-native:chat-sidebar-tabs:v1",
      storage: createJSONStorage(() => layoutStorage),
    },
  ),
);

function groupIdOf(groups: ChatSidebarTabsState["groups"], key: string): string | null {
  for (const [id, keys] of Object.entries(groups)) if (keys.includes(key)) return id;
  return null;
}

const NO_TABS: readonly string[] = [];

export function chatTabsFor(
  groups: ChatSidebarTabsState["groups"],
  key: string | null,
): readonly string[] {
  if (!key) return NO_TABS;
  const id = groupIdOf(groups, key);
  return id === null ? NO_TABS : (groups[id] ?? NO_TABS);
}

/** Add a chat started beside `fromKey` to that chat's tab strip. */
export function addChatSidebarTab(fromKey: string, key: string) {
  useChatSidebarTabs.setState((state) => {
    // A repeated mention navigates to its existing chat, which already owns a strip.
    if (fromKey === key || groupIdOf(state.groups, key) !== null) return state;
    const id = groupIdOf(state.groups, fromKey) ?? fromKey;
    const keys = state.groups[id] ?? [fromKey];
    const { [id]: _owner, ...sideChats } = state.sideChats;
    return {
      groups: { ...state.groups, [id]: [...keys, key] },
      sideChats: { ...sideChats, [key]: true },
    };
  });
}

export function adjacentChatTab(key: string): string | null {
  const keys = chatTabsFor(useChatSidebarTabs.getState().groups, key);
  const index = keys.indexOf(key);
  return keys[index + 1] ?? keys[index - 1] ?? null;
}

export function closeChatSidebarTab(key: string) {
  const state = useChatSidebarTabs.getState();
  const id = groupIdOf(state.groups, key);
  if (id === null) return;
  const keys = state.groups[id] ?? [];
  if (keys.length < 2) return;
  const rest = keys.filter((item) => item !== key);
  const { [id]: _removed, ...groups } = state.groups;
  const nextId = rest[0] ?? id;
  const { [nextId]: _owner, [key]: _closed, ...sideChats } = state.sideChats;
  useChatSidebarTabs.setState({ groups: { ...groups, [nextId]: rest }, sideChats });
}

// A Store Get may reuse a sidebar tab. Make its conversation reachable from
// Recent without selecting it or changing the other tabs in the group.
export function showChatInRecents(key: string) {
  const state = useChatSidebarTabs.getState();
  if (!state.sideChats[key]) return;
  const { [key]: _shown, ...sideChats } = state.sideChats;
  useChatSidebarTabs.setState({ sideChats });
}

export function readSideChatKeys(): ReadonlySet<string> {
  return new Set(Object.keys(useChatSidebarTabs.getState().sideChats));
}

/** The route params for a tab: its draft while unsent, otherwise the thread. */
export function chatTabRoute(ref: ScopedThreadRef):
  | { to: "/draft/$draftId"; params: { draftId: string } }
  | {
      to: "/$environmentId/$threadId";
      params: { environmentId: EnvironmentId; threadId: ThreadId };
    } {
  const drafts = useComposerDraftStore.getState();
  const draftId = drafts.getDraftIdByRef(ref);
  const draft = draftId ? drafts.getDraftSession(draftId) : null;
  if (draftId && draft && !draft.promotedTo) {
    return { to: "/draft/$draftId", params: { draftId } };
  }
  return {
    to: "/$environmentId/$threadId",
    params: { environmentId: ref.environmentId, threadId: ref.threadId },
  };
}

/** New-chat options for a chat beside an app: it keeps the app tabs and joins the chat tabs. */
export function newSideChatOptions(fromKey: string | null, environmentId: EnvironmentId) {
  const copy = copyTabsForNewChat(fromKey, environmentId);
  // A secondary tab can have focus without owning the conversation.
  const launch =
    fromKey && parseScopedThreadKey(fromKey)?.environmentId === environmentId
      ? readAppLaunch(fromKey)
      : undefined;
  return {
    onFreshDraft(threadId: ThreadId) {
      if ("onFreshDraft" in copy) copy.onFreshDraft(threadId);
      if (!fromKey) return;
      const key = scopedThreadKey({ environmentId, threadId });
      if (launch && useLauncherThreads.getState().get(key)?.tabs.includes(appLaunchTab(launch))) {
        rememberAppLaunch(key, launch);
      }
      addChatSidebarTab(fromKey, key);
    },
  };
}

/** Capture both the chat and its selected app before a job waits for a thread. */
export function captureAgentChatOrigin(editorId?: string) {
  const from = threadSelection.current;
  if (!from) return null;
  const active = useLauncherThreads.getState().get(from)?.active;
  if (editorId && active !== `editor:${editorId}`) return null;
  return { from, active };
}

export function addAgentChatTab(ref: ScopedThreadRef, origin = captureAgentChatOrigin()) {
  if (!origin || parseScopedThreadKey(origin.from)?.environmentId !== ref.environmentId) return;
  const { from, active } = origin;
  const key = scopedThreadKey(ref);
  if (from === key) return;
  const threads = useLauncherThreads.getState();
  if (active && !threads.has(key)) {
    const source = threads.get(from);
    if (!source?.tabs.includes(active)) return;
    visitThreadTabs(key, { ...source, active, hiddenTab: undefined, chat: true });
  }
  addChatSidebarTab(from, key);
}
