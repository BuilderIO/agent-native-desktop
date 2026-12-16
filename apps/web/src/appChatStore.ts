import {
  effectiveWorkspaceAppMode,
  openWorkspaceApp,
  reportWorkspaceAppError,
  selectedWorkspaceAppKey,
  shellAppKey,
  type ShellAppEntry,
} from "@agent-native/shell";
import { layoutStorage } from "@agent-native/shell/layoutPreferences";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { ScopedProjectRef, ScopedThreadRef } from "@t3tools/contracts";
import type { AnyRouter } from "@tanstack/react-router";
import { msg } from "gt-react";
import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";

import type { LauncherTabKey, LauncherThread } from "./launcherThreadTabs";
import { m } from "~/i18n/messages";
import { useComposerDraftStore, type DraftId } from "./composerDraftStore";
import {
  resolveAppChat,
  resolveReopenAppChat,
  type AppChatChoice,
  type AppChatRef,
} from "./lib/appChat.logic";
import type { NewThreadHandler } from "./hooks/useHandleNewThread";
import { readThreadShell } from "./state/entities";
import { buildThreadRouteParams } from "./threadRoutes";

// The launch identity and icon stay fixed as the thread changes tabs.
type AppLaunch =
  | { readonly editor: string }
  | {
      readonly workspace: Pick<
        ShellAppEntry,
        "workspaceId" | "appId" | "displayName" | "catalogId" | "icon"
      >;
    };

type ThreadLayout = Pick<LauncherThread, "tabs" | "active" | "chat" | "hiddenTab">;

interface AppChatStoreState {
  readonly layoutByThread: Readonly<Record<string, ThreadLayout>>;
  readonly launchByThread: Readonly<Record<string, AppLaunch>>;
  /** Each workspace app's current chat, keyed by its shell app key. */
  readonly currentByApp: Readonly<Record<string, AppChatRef>>;
  readonly remember: (appKey: string, chat: AppChatRef) => void;
  /** The app each thread last showed beside it, or null when it last showed chat only. */
  readonly lastAppByThread: Readonly<Record<string, string | null>>;
  readonly rememberThreadApp: (threadKey: string, appKey: string | null) => void;
  /** The app each thread showed most recently, kept after its pane closes so the chat can reopen it. */
  readonly lastShownAppByThread: Readonly<Record<string, string>>;
  /** The chat-list icon of a thread started with an @-tag; display only, unlike originApp. */
  readonly iconAppByThread: Readonly<Record<string, string>>;
  readonly rememberThreadIconApp: (threadKey: string, appKey: string) => void;
}

const THREAD_APP_LIMIT = 500;

const useAppChatStore = create<AppChatStoreState>()(
  persist(
    (set) => ({
      layoutByThread: {},
      launchByThread: {},
      currentByApp: {},
      remember: (appKey, chat) =>
        set((state) => {
          const current = state.currentByApp[appKey];
          if (current && sameAppChat(current, chat)) return state;
          return { currentByApp: { ...state.currentByApp, [appKey]: chat } };
        }),
      lastAppByThread: {},
      lastShownAppByThread: {},
      iconAppByThread: {},
      rememberThreadIconApp: (threadKey, appKey) =>
        set((state) =>
          state.iconAppByThread[threadKey] === undefined
            ? { iconAppByThread: withThreadEntry(state.iconAppByThread, threadKey, appKey) }
            : state,
        ),
      rememberThreadApp: (threadKey, appKey) =>
        set((state) => {
          const shownChanged = appKey !== null && state.lastShownAppByThread[threadKey] !== appKey;
          if (state.lastAppByThread[threadKey] === appKey && !shownChanged) return state;
          return {
            lastAppByThread: withThreadEntry(state.lastAppByThread, threadKey, appKey),
            ...(shownChanged
              ? {
                  lastShownAppByThread: withThreadEntry(
                    state.lastShownAppByThread,
                    threadKey,
                    appKey,
                  ),
                }
              : {}),
          };
        }),
    }),
    {
      name: "agent-native:app-chats:v1",
      storage: createJSONStorage(() => layoutStorage),
      partialize: (state) => ({
        layoutByThread: state.layoutByThread,
        launchByThread: state.launchByThread,
        currentByApp: state.currentByApp,
        lastAppByThread: state.lastAppByThread,
        lastShownAppByThread: state.lastShownAppByThread,
        iconAppByThread: state.iconAppByThread,
      }),
    },
  ),
);

/** Moves the thread's entry to the newest end, dropping the oldest past THREAD_APP_LIMIT. */
function withThreadEntry<T>(
  entries: Readonly<Record<string, T>>,
  threadKey: string,
  value: T,
): Record<string, T> {
  const kept = Object.entries(entries).filter(([key]) => key !== threadKey);
  return Object.fromEntries([
    ...kept.slice(Math.max(0, kept.length + 1 - THREAD_APP_LIMIT)),
    [threadKey, value],
  ]);
}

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
  store = useComposerDraftStore.getState(),
): string | null {
  if (target.kind === "server") return scopedThreadKey(target.threadRef);
  const draft = store.getDraftSession(target.draftId);
  if (!draft) return null;
  return scopedThreadKey(
    draft.promotedTo ?? { environmentId: draft.environmentId, threadId: draft.threadId },
  );
}

export function rememberAppLaunch(key: string, app: AppLaunch) {
  useAppChatStore.setState((state) =>
    state.launchByThread[key]
      ? state
      : {
          launchByThread: withThreadEntry(state.launchByThread, key, app),
        },
  );
}

export function readThreadLayout(key: string) {
  return useAppChatStore.getState().layoutByThread[key];
}

export function rememberThreadLayout(key: string, layout: ThreadLayout) {
  // A photo copy is a window-local document. Its launch identity can reopen the editor.
  const stable = (tab: LauncherTabKey) =>
    tab.startsWith("editor:photo-copy-") ? "editor:photocraft" : tab;
  const previous = readThreadLayout(key);
  if (
    previous?.tabs === layout.tabs &&
    previous.chat === layout.chat &&
    previous.active === layout.active &&
    previous.hiddenTab === layout.hiddenTab
  )
    return;
  const tabs = layout.tabs.some((tab) => stable(tab) !== tab)
    ? [...new Set(layout.tabs.map(stable))]
    : layout.tabs;
  const active = layout.active && stable(layout.active);
  const hiddenTab = layout.hiddenTab && stable(layout.hiddenTab);
  const chat = layout.chat;
  useAppChatStore.setState((state) => ({
    layoutByThread: withThreadEntry(state.layoutByThread, key, { tabs, active, hiddenTab, chat }),
  }));
}

export function readAppLaunch(key: string) {
  return useAppChatStore.getState().launchByThread[key];
}

export function useAppLaunch(key: string) {
  return useAppChatStore((state) => state.launchByThread[key]);
}

export function rememberThreadApp(threadKey: string, appKey: string | null): void {
  useAppChatStore.getState().rememberThreadApp(threadKey, appKey);
}

export function readThreadApp(threadKey: string | null): string | null | undefined {
  return threadKey ? useAppChatStore.getState().lastAppByThread[threadKey] : undefined;
}

/** Sets a thread's chat-list icon once; later calls keep the first app. */
export function rememberThreadIconApp(threadKey: string, appKey: string): void {
  useAppChatStore.getState().rememberThreadIconApp(threadKey, appKey);
}

export function readThreadIconApp(threadKey: string): string | undefined {
  return useAppChatStore.getState().iconAppByThread[threadKey];
}

export function useThreadIconApp(threadKey: string): string | undefined {
  return useAppChatStore((state) => state.iconAppByThread[threadKey]);
}

/** The app the thread showed most recently, even after its pane closed. */
export function readThreadLastShownApp(threadKey: string | null): string | undefined {
  return threadKey ? useAppChatStore.getState().lastShownAppByThread[threadKey] : undefined;
}

/**
 * The app a chat's header offers to reopen once its pane is closed: the app it showed last, else the
 * app the chat was started from. Null when the chat never used an app.
 */
export function useThreadReopenApp(
  threadKey: string | null,
  originApp: string | null | undefined,
): string | null {
  const lastShown = useAppChatStore((state) => {
    if (!threadKey) return undefined;
    const hidden = state.layoutByThread[threadKey]?.hiddenTab;
    return hidden?.startsWith("workspace:")
      ? hidden.slice("workspace:".length)
      : state.lastShownAppByThread[threadKey];
  });
  return lastShown ?? originApp ?? null;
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

async function navigateToAppChatChoice(
  input: AppChatNavigation & { readonly appKey: string },
  choice: AppChatChoice,
): Promise<void> {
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
  await navigateToAppChatChoice(input, choice);
}

export async function reopenAppChat(
  input: AppChatNavigation & {
    readonly appKey: string;
    readonly currentChat: AppChatRef | null;
  },
): Promise<void> {
  const drafts = useComposerDraftStore.getState();
  const choice = resolveReopenAppChat({
    appKey: input.appKey,
    current: input.currentChat,
    remembered: useAppChatStore.getState().currentByApp[input.appKey],
    readDraft: (draftId) => drafts.getDraftSession(draftId),
    readPromotedDraftRedirect: (draftId) => drafts.getPromotedDraftRedirect(draftId),
    hasDraftForThread: (threadRef) => drafts.getDraftThreadByRef(threadRef) !== null,
    readThread: (threadRef) => readThreadShell(threadRef),
  });
  if (choice.kind === "keep") return;
  await navigateToAppChatChoice(input, choice);
}

export async function openAppWithChat(
  input: AppChatNavigation & { readonly entry: ShellAppEntry },
): Promise<void> {
  const appKey = shellAppKey(input.entry);
  const mode = effectiveWorkspaceAppMode();
  try {
    // Switch the chat first so the previous chat keeps its last app.
    if (mode === "panel") await showAppChat({ ...input, appKey });
    if (selectedWorkspaceAppKey() !== appKey) {
      await openWorkspaceApp(input.entry, mode, { persist: false });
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
