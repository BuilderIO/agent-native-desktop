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
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ScopedProjectRef, ScopedThreadRef } from "@t3tools/contracts/environment";
import type { AnyRouter } from "@tanstack/react-router";
import { msg } from "gt-react";
import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";

import { threadSelection, type LauncherTabKey, type LauncherThread } from "./launcherThreadTabs";
import { m } from "~/i18n/messages";
import { useComposerDraftStore, type DraftId } from "./composerDraftStore";
import {
  isLiveAppChat,
  resolveReopenAppChat,
  type AppChatChoice,
  type AppChatRef,
} from "./lib/appChat.logic";
import type { NewThreadHandler } from "./hooks/useHandleNewThread";
import { readThreadShell, resolveAppChatThread } from "./state/entities";
import { readPrimaryEnvironmentId } from "./state/environments";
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

type ThreadLayout = Pick<LauncherThread, "tabs" | "active" | "chat" | "hiddenTab"> & {
  readonly closed?: boolean;
};

interface AppChatStoreState {
  readonly layoutByThread: Readonly<Record<string, ThreadLayout>>;
  readonly launchByThread: Readonly<Record<string, AppLaunch>>;
  /** Scoped by environment and shell app key. Older entries used just the app key. */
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

function appChatKey(environmentId: EnvironmentId, appKey: string) {
  return JSON.stringify([environmentId, appKey]);
}

export function rememberAppChatForRoute(
  originApp: string | null | undefined,
  target: { kind: "server"; threadRef: ScopedThreadRef } | { kind: "draft"; draftId: DraftId },
): void {
  if (!originApp) return;
  const remember = useAppChatStore.getState().remember;
  if (target.kind === "server") {
    remember(appChatKey(target.threadRef.environmentId, originApp), {
      kind: "thread",
      ...target.threadRef,
    });
    return;
  }
  const draft = useComposerDraftStore.getState().getDraftSession(target.draftId);
  if (!draft) return;
  remember(appChatKey(draft.environmentId, originApp), target);
}

// Promotion keeps the route key. Persist only confirmed sends, and only while that draft
// is still the app's chosen chat. A discarded draft also has a reserved thread ID.
export function subscribeAppChatPromotions() {
  return useComposerDraftStore.subscribe((state, previous) => {
    if (state.promotedDraftRedirects === previous.promotedDraftRedirects) return;
    const { currentByApp, remember } = useAppChatStore.getState();
    for (const [key, saved] of Object.entries(currentByApp)) {
      if (saved.kind !== "draft") continue;
      const ref = state.promotedDraftRedirects[saved.draftId];
      const draft = previous.draftThreadsByThreadKey[saved.draftId];
      if (!ref || !draft?.originApp || draft.environmentId !== ref.environmentId) continue;
      const appKey = appChatKey(ref.environmentId, draft.originApp);
      if (key === appKey || (key === draft.originApp && !currentByApp[appKey])) {
        remember(appKey, { kind: "thread", ...ref });
      }
    }
  });
}

function rememberedAppChat(appKey: string, environmentId: EnvironmentId | null) {
  if (!environmentId) return;
  const { currentByApp } = useAppChatStore.getState();
  const saved = currentByApp[appChatKey(environmentId, appKey)] ?? currentByApp[appKey];
  if (!saved) return;
  if (saved.kind === "thread") return saved.environmentId === environmentId ? saved : undefined;
  const drafts = useComposerDraftStore.getState();
  const draft = drafts.getDraftSession(saved.draftId);
  const ref = drafts.getPromotedDraftRedirect(saved.draftId);
  if ((draft?.environmentId ?? ref?.environmentId) !== environmentId) return;
  return saved;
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

export function rememberWorkspaceLaunch(key: string, entry: ShellAppEntry) {
  const { workspaceId, appId, displayName, icon, catalogId } = entry;
  rememberAppLaunch(key, {
    workspace: {
      workspaceId,
      appId,
      displayName,
      ...(icon && { icon }),
      ...(catalogId && { catalogId }),
    },
  });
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

export function markChatTabClosed(key: string) {
  const layout = readThreadLayout(key);
  if (!layout) return;
  useAppChatStore.setState((state) => ({
    layoutByThread: withThreadEntry(state.layoutByThread, key, { ...layout, closed: true }),
  }));
}

export function rememberThreadLayout(key: string, layout: ThreadLayout) {
  // A photo copy is a window-local document. Its launch identity can reopen the editor.
  const stable = (tab: LauncherTabKey) =>
    tab.startsWith("editor:photo-copy-") ? "editor:photocraft" : tab;
  const previous = readThreadLayout(key);
  if (
    !previous?.closed &&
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

export function appLaunchTab(app: AppLaunch): LauncherTabKey {
  return "editor" in app ? `editor:${app.editor}` : `workspace:${shellAppKey(app.workspace)}`;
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
  choice: Exclude<AppChatChoice, { kind: "lookup" }>,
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

let chatRequest = 0;

export async function showAppChat(
  input: AppChatNavigation & { readonly appKey: string },
): Promise<void> {
  await reopenAppChat({ ...input, currentChat: null });
}

export async function reopenAppChat(
  input: AppChatNavigation & {
    readonly appKey: string;
    readonly currentChat: AppChatRef | null;
  },
) {
  const request = ++chatRequest;
  const drafts = useComposerDraftStore.getState();
  const environmentId = input.projectRef?.environmentId ?? readPrimaryEnvironmentId();
  const remembered = rememberedAppChat(input.appKey, environmentId);
  const choice = resolveReopenAppChat({
    appKey: input.appKey,
    current: input.currentChat,
    remembered,
    readDraft: (draftId) => drafts.getDraftSession(draftId),
    readPromotedDraftRedirect: (draftId) => drafts.getPromotedDraftRedirect(draftId),
    hasDraftForThread: (threadRef) => drafts.getDraftThreadByRef(threadRef) !== null,
    readThread: (ref) =>
      ref.environmentId === environmentId ? (readThreadShell(ref) ?? undefined) : null,
  });
  if (choice.kind === "keep") return true;
  if (choice.kind !== "lookup") {
    await navigateToAppChatChoice(input, choice);
    return request === chatRequest;
  }
  const selected = threadSelection.current;
  const app = selectedWorkspaceAppKey();
  const shell = await resolveAppChatThread(choice.threadRef);
  if (
    request !== chatRequest ||
    selected !== threadSelection.current ||
    app !== selectedWorkspaceAppKey() ||
    remembered !== rememberedAppChat(input.appKey, environmentId)
  )
    return false;
  if (shell === undefined) return true;
  await navigateToAppChatChoice(
    input,
    isLiveAppChat(shell) && shell.originApp === input.appKey
      ? { kind: "thread", threadRef: choice.threadRef }
      : { kind: "create" },
  );
  return request === chatRequest;
}

export async function openAppWithChat(
  input: AppChatNavigation & { readonly entry: ShellAppEntry },
): Promise<void> {
  const appKey = shellAppKey(input.entry);
  const mode = effectiveWorkspaceAppMode();
  try {
    // Switch the chat first so the previous chat keeps its last app.
    if (mode === "panel") {
      if (!(await reopenAppChat({ ...input, appKey, currentChat: null }))) return;
    } else chatRequest++;
    if (selectedWorkspaceAppKey() !== appKey) {
      await openWorkspaceApp(input.entry, mode, { persist: false });
    }
  } catch (cause) {
    reportWorkspaceAppError(
      cause instanceof Error
        ? cause.message
        : m(msg`Could not open ${{ name: input.entry.displayName }}.`),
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
