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
}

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
    }),
    {
      name: "agent-native:app-chats:v1",
      storage: createJSONStorage(() => localStorage),
      partialize: (state) => ({ currentByApp: state.currentByApp }),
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
  if (choice.kind === "thread") {
    await input.router.navigate({
      to: "/$environmentId/$threadId",
      params: buildThreadRouteParams(choice.threadRef),
    });
    return;
  }
  if (choice.kind === "draft") {
    await input.router.navigate({ to: "/draft/$draftId", params: { draftId: choice.draftId } });
    return;
  }
  if (!input.projectRef) return;
  const created = await input.handleNewThread(input.projectRef, { originApp: input.appKey });
  // A reused draft can already be on screen, so no route change records it.
  if (created)
    useAppChatStore.getState().remember(input.appKey, { kind: "draft", draftId: created.draftId });
}
