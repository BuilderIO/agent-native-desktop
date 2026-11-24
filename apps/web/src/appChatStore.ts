import {
  effectiveWorkspaceAppMode,
  openWorkspaceApp,
  reportWorkspaceAppError,
  selectedWorkspaceAppKey,
  shellAppKey,
  type ShellAppEntry,
  type WorkspaceAppMode,
} from "@agent-native/shell";
import { layoutStorage } from "@agent-native/shell/layoutPreferences";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { ScopedProjectRef, ScopedThreadRef } from "@t3tools/contracts";
import type { AnyRouter } from "@tanstack/react-router";
import { msg } from "gt-react";
import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";

import { m } from "~/i18n/messages";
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
      storage: createJSONStorage(() => layoutStorage),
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
interface AppChatNavigation {
  readonly router: AnyRouter;
  readonly projectRef: ScopedProjectRef | null;
  readonly handleNewThread: NewThreadHandler;
}

export async function showAppChat(
  input: AppChatNavigation & { readonly appKey: string },
): Promise<void> {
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
  await input.handleNewThread(input.projectRef, { fresh: true, originApp: input.appKey });
}

export async function openAppWithChat(
  input: AppChatNavigation & { readonly entry: ShellAppEntry; readonly mode: WorkspaceAppMode },
): Promise<void> {
  const appKey = shellAppKey(input.entry);
  try {
    // Switch the chat first so the previous chat keeps its last app.
    if (input.mode === "panel") await showAppChat({ ...input, appKey });
    if (selectedWorkspaceAppKey() !== appKey || effectiveWorkspaceAppMode() !== input.mode) {
      await openWorkspaceApp(input.entry, input.mode, { persist: false });
    }
  } catch (cause) {
    reportWorkspaceAppError(
      cause instanceof Error
        ? cause.message
        : m(msg("Could not open {name}.", { name: input.entry.displayName })),
    );
  }
}

// Index once per structural update; each message reads only its own turn, never the thread's last app.
const messageAppsByProjection = new WeakMap<object, Map<string, string>>();

export function messageAppFromTurn(
  projection:
    | {
        readonly runs: ReadonlyArray<{ readonly id: string; readonly userMessageId: string }>;
        readonly turnItems: ReadonlyArray<{
          readonly type: string;
          readonly runId: string | null;
          readonly status: string;
          readonly toolName?: string | null;
          readonly input?: unknown;
        }>;
      }
    | null
    | undefined,
  messageId: string,
): string | null {
  if (!projection) return null;
  let apps = messageAppsByProjection.get(projection);
  if (!apps) {
    apps = new Map();
    const prompts = new Map(projection.runs.map((run) => [run.id, run.userMessageId]));
    for (const item of projection.turnItems) {
      if (
        item.type !== "dynamic_tool" ||
        item.runId === null ||
        (item.status !== "completed" && item.status !== "running") ||
        !/(?:^|[.\s_])agent_native_app_(?:open|call|read)$/.test(item.toolName ?? "") ||
        typeof item.input !== "object" ||
        item.input === null ||
        !("app" in item.input) ||
        typeof item.input.app !== "string"
      )
        continue;
      const prompt = prompts.get(item.runId);
      if (prompt) apps.set(prompt, item.input.app);
    }
    messageAppsByProjection.set(projection, apps);
  }
  return apps.get(messageId) ?? null;
}
