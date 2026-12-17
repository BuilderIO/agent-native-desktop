import type { EnvironmentId, ScopedThreadRef, ThreadId } from "@t3tools/contracts";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { layoutStorage } from "@agent-native/shell/layoutPreferences";
import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";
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
  /** Chats started from a sidebar's New chat. They live in its tabs, not in Recent. */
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
    const id = groupIdOf(state.groups, fromKey) ?? fromKey;
    const keys = state.groups[id] ?? [fromKey];
    return {
      groups: { ...state.groups, [id]: keys.includes(key) ? keys : [...keys, key] },
      sideChats: { ...state.sideChats, [key]: true },
    };
  });
}

/** Remove a tab and return the neighbour to show, or null when it was not open or last. */
export function closeChatSidebarTab(key: string): string | null {
  const state = useChatSidebarTabs.getState();
  const id = groupIdOf(state.groups, key);
  if (id === null) return null;
  const keys = state.groups[id] ?? [];
  if (keys.length < 2) return null;
  const index = keys.indexOf(key);
  const rest = keys.filter((item) => item !== key);
  const { [id]: _removed, ...groups } = state.groups;
  const nextId = rest[0] ?? id;
  useChatSidebarTabs.setState({ groups: { ...groups, [nextId]: rest } });
  return rest[Math.min(index, rest.length - 1)] ?? null;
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
  return {
    onFreshDraft(threadId: ThreadId) {
      if ("onFreshDraft" in copy) copy.onFreshDraft(threadId);
      if (fromKey) addChatSidebarTab(fromKey, scopedThreadKey({ environmentId, threadId }));
    },
  };
}

/**
 * An agent run started for the person (a mod install, an adaptation) opens as a tab beside the
 * chat they are in, with the same open apps, so it is always visible and repliable.
 */
export function addAgentChatTab(ref: ScopedThreadRef) {
  const from = threadSelection.current;
  const key = scopedThreadKey(ref);
  if (!from || from === key) return;
  const threads = useLauncherThreads.getState();
  const source = threads.get(from);
  if (source?.active && !threads.get(key)) {
    visitThreadTabs(key, { ...source, tabs: [...source.tabs], chat: true });
  }
  addChatSidebarTab(from, key);
}
