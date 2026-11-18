import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { ScopedProjectRef, ScopedThreadRef } from "@t3tools/contracts";
import type { AnyRouter } from "@tanstack/react-router";
import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";

import { useComposerDraftStore, type DraftId } from "./composerDraftStore";
import { resolveAppChat, type AppChatRef } from "./lib/appChat.logic";
import type { NewThreadHandler } from "./hooks/useHandleNewThread";
import { readThreadShell } from "./state/entities";
import { buildThreadRouteParams } from "./threadRoutes";

interface AppChatStoreState {
  /** Each workspace app's current chat, keyed by its shell app key. */
  readonly currentByApp: Readonly<Record<string, AppChatRef>>;
  readonly remember: (appKey: string, chat: AppChatRef) => void;
  /** The app each thread last showed beside it, keyed by scoped thread key, oldest first. */
  readonly lastAppByThread: Readonly<Record<string, string>>;
  readonly rememberThreadApp: (threadKey: string, appKey: string) => void;
}

const THREAD_APP_LIMIT = 500;

const useAppChatStore = create<AppChatStoreState>()(
  persist(
    (set) => ({
      currentByApp: {},
      remember: (appKey, chat) =>
        set((state) => {
          const current = state.currentByApp[appKey];
          if (current && sameAppChat(current, chat)) return state;
          return { currentByApp: { ...state.currentByApp, [appKey]: chat } };
        }),
      lastAppByThread: {},
      rememberThreadApp: (threadKey, appKey) =>
        set((state) => {
          if (state.lastAppByThread[threadKey] === appKey) return state;
          const kept = Object.entries(state.lastAppByThread).filter(([key]) => key !== threadKey);
          return {
            lastAppByThread: Object.fromEntries([
              ...kept.slice(Math.max(0, kept.length + 1 - THREAD_APP_LIMIT)),
              [threadKey, appKey],
            ]),
          };
        }),
    }),
    {
      name: "agent-native:app-chats:v1",
      storage: createJSONStorage(() => localStorage),
      partialize: (state) => ({
        currentByApp: state.currentByApp,
        lastAppByThread: state.lastAppByThread,
      }),
    },
  ),
);

function sameAppChat(left: AppChatRef, right: AppChatRef): boolean {
  if (left.kind === "draft") return right.kind === "draft" && left.draftId === right.draftId;
  return (
    right.kind === "thread" &&
    left.environmentId === right.environmentId &&
    left.threadId === right.threadId
  );
}

export function rememberAppChatForRoute(
  originApp: string | null | undefined,
  target: { kind: "server"; threadRef: ScopedThreadRef } | { kind: "draft"; draftId: DraftId },
): void {
  if (!originApp) return;
  useAppChatStore
    .getState()
    .remember(
      originApp,
      target.kind === "server"
        ? { kind: "thread", ...target.threadRef }
        : { kind: "draft", draftId: target.draftId },
    );
}

/** The thread a route shows, keyed so a draft and the thread it is sent as share one key. */
export function threadAppKeyForRoute(
  target: { kind: "server"; threadRef: ScopedThreadRef } | { kind: "draft"; draftId: DraftId },
): string | null {
  if (target.kind === "server") return scopedThreadKey(target.threadRef);
  const draft = useComposerDraftStore.getState().getDraftSession(target.draftId);
  if (!draft) return null;
  return scopedThreadKey(
    draft.promotedTo ?? { environmentId: draft.environmentId, threadId: draft.threadId },
  );
}

export function rememberThreadApp(threadKey: string, appKey: string): void {
  useAppChatStore.getState().rememberThreadApp(threadKey, appKey);
}

export function readThreadApp(threadKey: string | null): string | null {
  return threadKey ? (useAppChatStore.getState().lastAppByThread[threadKey] ?? null) : null;
}

/**
 * Show the app's own chat: the one it last showed while that still belongs to it, else a new one
 * started for the app, which becomes its current chat.
 */
export async function showAppChat(input: {
  readonly appKey: string;
  readonly router: AnyRouter;
  readonly projectRef: ScopedProjectRef | null;
  readonly handleNewThread: NewThreadHandler;
}): Promise<void> {
  const drafts = useComposerDraftStore.getState();
  const choice = resolveAppChat({
    appKey: input.appKey,
    remembered: useAppChatStore.getState().currentByApp[input.appKey],
    readDraft: (draftId) => drafts.getDraftSession(draftId),
    readThread: (threadRef) => readThreadShell(threadRef),
  });
  // The app's own chat now shows that app, so selecting it must not switch to an app it showed before.
  if (choice.kind === "thread") {
    rememberThreadApp(scopedThreadKey(choice.threadRef), input.appKey);
    await input.router.navigate({
      to: "/$environmentId/$threadId",
      params: buildThreadRouteParams(choice.threadRef),
    });
    return;
  }
  if (choice.kind === "draft") {
    const threadKey = threadAppKeyForRoute({ kind: "draft", draftId: choice.draftId });
    if (threadKey) rememberThreadApp(threadKey, input.appKey);
    await input.router.navigate({ to: "/draft/$draftId", params: { draftId: choice.draftId } });
    return;
  }
  if (!input.projectRef) return;
  const created = await input.handleNewThread(input.projectRef, { originApp: input.appKey });
  // A reused draft can already be on screen, so no route change records it.
  if (created)
    useAppChatStore.getState().remember(input.appKey, { kind: "draft", draftId: created.draftId });
}
