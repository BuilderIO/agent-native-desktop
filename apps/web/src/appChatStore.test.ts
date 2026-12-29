import { expect, it, vi } from "vite-plus/test";
import { ALWAYS_ON_DEFAULT_THREAD_ID } from "@t3tools/shared/alwaysOnPolicy";
import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";

const shell = vi.hoisted(() => ({
  mode: "panel" as "panel" | "fullPage",
  selectedApp: null as string | null,
  open: vi.fn(async (..._args: unknown[]) => null),
}));

vi.mock("@agent-native/shell", () => ({
  effectiveWorkspaceAppMode: () => shell.mode,
  openWorkspaceApp: shell.open,
  reportWorkspaceAppError: vi.fn(),
  selectedWorkspaceAppKey: () => shell.selectedApp,
  shellAppKey: (entry: { appId: string }) => entry.appId,
}));

import {
  messageAppFromTurn,
  openAppWithChat,
  readThreadApp,
  readThreadLayout,
  rememberThreadLayout,
  readThreadLastShownApp,
  rememberThreadApp,
  rememberAppChatForRoute,
  reopenAppChat,
  readThreadIconApp,
  rememberThreadIconApp,
} from "./appChatStore";
import { DraftId, useComposerDraftStore } from "./composerDraftStore";

const threadShells = vi.hoisted(() => new Map<string, unknown>());
const projectId = ProjectId.make("app-chat-project");

vi.mock("./state/environments", () => ({ readPrimaryEnvironmentId: () => "local" }));
const resolveThread = vi.hoisted(() => vi.fn());
vi.mock("./state/entities", () => ({
  resolveAppChatThread: resolveThread,
  readThreadShell: vi.fn(
    (ref: { environmentId: string; threadId: string }) =>
      threadShells.get(`${ref.environmentId}:${ref.threadId}`) ?? null,
  ),
}));

it("keeps a dismissed chat pane closed while switching apps", async () => {
  shell.mode = "fullPage";
  shell.selectedApp = null;
  shell.open.mockClear();
  const navigate = vi.fn();
  const handleNewThread = vi.fn();
  const entry = { appId: "calendar" } as never;
  const input = {
    entry,
    router: { navigate } as never,
    projectRef: { environmentId: EnvironmentId.make("local"), projectId: "project" } as never,
    handleNewThread,
  };

  await openAppWithChat(input);
  shell.selectedApp = "calendar";
  await openAppWithChat({ ...input, entry: { appId: "mail" } as never });

  expect(shell.open).toHaveBeenNthCalledWith(1, entry, "fullPage", { persist: false });
  expect(shell.open).toHaveBeenNthCalledWith(2, { appId: "mail" }, "fullPage", {
    persist: false,
  });
  expect(navigate).not.toHaveBeenCalled();
  expect(handleNewThread).not.toHaveBeenCalled();
});

it("remembers whether a thread last showed an app or chat only", () => {
  const threadKey = "environment-test:thread-layout-memory";
  expect(readThreadApp(threadKey)).toBeUndefined();
  rememberThreadApp(threadKey, "calendar");
  expect(readThreadApp(threadKey)).toBe("calendar");
  rememberThreadApp(threadKey, null);
  expect(readThreadApp(threadKey)).toBeNull();
});

it("uses the app opened or acted on by this message's turn, never an earlier turn", () => {
  const runs = [
    { id: "social-turn", userMessageId: "tweet" },
    { id: "calendar-turn", userMessageId: "today-at-8pm" },
    { id: "next-turn", userMessageId: "next" },
  ];
  const tool = (
    runId: string,
    app: string,
    toolName = "mcp__t3-code__agent_native_app_open",
    status = "completed",
  ) => ({
    type: "dynamic_tool",
    runId,
    toolName,
    status,
    input: { app },
  });
  const projection = {
    runs,
    turnItems: [tool("social-turn", "social"), tool("calendar-turn", "calendar")],
  };
  expect(messageAppFromTurn(projection, "today-at-8pm")).toBe("calendar");
  expect(messageAppFromTurn(projection, "tweet")).toBe("social");
  expect(messageAppFromTurn(projection, "next")).toBeNull();
  expect(
    messageAppFromTurn(
      { runs, turnItems: [tool("calendar-turn", "calendar", "agent_native_app_call")] },
      "today-at-8pm",
    ),
  ).toBe("calendar");
  expect(
    messageAppFromTurn(
      { runs, turnItems: [tool("calendar-turn", "social", "agent_native_app_open", "failed")] },
      "today-at-8pm",
    ),
  ).toBeNull();
  expect(
    messageAppFromTurn(
      { runs, turnItems: [tool("calendar-turn", "social", "mcp__other__tool")] },
      "today-at-8pm",
    ),
  ).toBeNull();
});

it("keeps the last shown app after the pane closes so the chat can reopen it", () => {
  const threadKey = "environment-test:thread-reopen-memory";
  expect(readThreadLastShownApp(threadKey)).toBeUndefined();
  rememberThreadApp(threadKey, "calendar");
  rememberThreadApp(threadKey, null);
  expect(readThreadApp(threadKey)).toBeNull();
  expect(readThreadLastShownApp(threadKey)).toBe("calendar");
  rememberThreadApp(threadKey, "mail");
  rememberThreadApp(threadKey, null);
  expect(readThreadLastShownApp(threadKey)).toBe("mail");
});

it("keeps the first tagged app as a thread's icon and leaves its shown app alone", () => {
  rememberThreadIconApp("env:icon-thread", "calendar");
  rememberThreadIconApp("env:icon-thread", "mail");
  expect(readThreadIconApp("env:icon-thread")).toBe("calendar");
  expect(readThreadApp("env:icon-thread")).toBeUndefined();
  expect(readThreadLastShownApp("env:icon-thread")).toBeUndefined();
});

it("reopening the chat sidebar keeps Assistant, cross-app threads, general threads, and drafts without creating a new chat", async () => {
  const environmentId = EnvironmentId.make("local");
  const assistantThreadId = ThreadId.make(ALWAYS_ON_DEFAULT_THREAD_ID);
  const mailThreadId = ThreadId.make("mail-thread");
  const generalThreadId = ThreadId.make("general-thread");
  const archivedThreadId = ThreadId.make("archived-thread");
  const draftId = DraftId.make("draft-unsent");
  threadShells.clear();
  threadShells.set(`${environmentId}:${assistantThreadId}`, {
    originApp: null,
    archivedAt: null,
  });
  threadShells.set(`${environmentId}:${mailThreadId}`, {
    originApp: "mail",
    archivedAt: null,
  });
  threadShells.set(`${environmentId}:${generalThreadId}`, {
    originApp: null,
    archivedAt: null,
  });
  threadShells.set(`${environmentId}:${archivedThreadId}`, {
    originApp: "mail",
    archivedAt: "2026-12-09T00:00:00.000Z",
  });
  useComposerDraftStore.getState().setProjectDraftThreadId({ environmentId, projectId }, draftId);

  const navigate = vi.fn(async () => {});
  const handleNewThread = vi.fn();
  const projectRef = { environmentId, projectId: "project" } as never;
  const router = { navigate } as never;

  for (const [appKey, currentChat] of [
    ["docs", { kind: "thread", environmentId, threadId: assistantThreadId } as const],
    ["docs", { kind: "thread", environmentId, threadId: mailThreadId } as const],
    ["calendar", { kind: "thread", environmentId, threadId: generalThreadId } as const],
    ["docs", { kind: "draft", draftId } as const],
  ] as const) {
    await reopenAppChat({
      appKey,
      currentChat,
      router,
      projectRef,
      handleNewThread: handleNewThread as never,
    });
  }

  expect(navigate).not.toHaveBeenCalled();
  expect(handleNewThread).not.toHaveBeenCalled();

  await reopenAppChat({
    appKey: "docs",
    currentChat: { kind: "thread", environmentId, threadId: archivedThreadId },
    router,
    projectRef: null,
    handleNewThread: handleNewThread as never,
  });
  expect(handleNewThread).not.toHaveBeenCalled();

  await reopenAppChat({
    appKey: "docs",
    currentChat: { kind: "thread", environmentId, threadId: archivedThreadId },
    router,
    projectRef,
    handleNewThread: handleNewThread as never,
  });
  expect(handleNewThread).toHaveBeenCalledExactlyOnceWith(projectRef, {
    fresh: true,
    originApp: "docs",
  });
});

it("can reopen a remembered app thread without a project but cannot start one", async () => {
  const appKey = "launcher-design";
  const navigate = vi.fn(async () => {});
  const input = {
    appKey,
    router: { navigate } as never,
    projectRef: null,
    currentChat: null,
    handleNewThread: vi.fn() as never,
  };
  await reopenAppChat(input);
  expect(input.handleNewThread).not.toHaveBeenCalled();
  expect(navigate).not.toHaveBeenCalled();

  const threadRef = {
    environmentId: EnvironmentId.make("local"),
    threadId: ThreadId.make("launcher-design-thread"),
  };
  threadShells.set(`${threadRef.environmentId}:${threadRef.threadId}`, {
    originApp: appKey,
    archivedAt: null,
  });
  rememberAppChatForRoute(appKey, { kind: "server", threadRef });
  await reopenAppChat(input);
  expect(navigate).toHaveBeenCalledWith({ to: "/$environmentId/$threadId", params: threadRef });
});

it("keeps independent layouts for the same thread id on different environments without saving document ids", () => {
  rememberThreadLayout("local:shared", {
    tabs: ["editor:photo-copy-456", "editor:photocraft", "workspace:calendar"],
    active: "editor:photo-copy-456",
    chat: false,
  });
  rememberThreadLayout("remote:shared", {
    tabs: ["workspace:calendar"],
    active: null,
    hiddenTab: "workspace:calendar",
    chat: true,
  });
  expect(readThreadLayout("local:shared")).toEqual({
    tabs: ["editor:photocraft", "workspace:calendar"],
    active: "editor:photocraft",
    chat: false,
  });
  expect(readThreadLayout("remote:shared")).toEqual({
    tabs: ["workspace:calendar"],
    active: null,
    hiddenTab: "workspace:calendar",
    chat: true,
  });
});

it("keeps the exact app chat in each environment through promotion and a cold restart", async () => {
  const appKey = "restart-design";
  const local = { environmentId: EnvironmentId.make("local"), threadId: ThreadId.make("sent") };
  const remote = {
    environmentId: EnvironmentId.make("remote"),
    threadId: ThreadId.make("remote-sent"),
  };
  const draftId = DraftId.make("restart-draft");
  const storage = new Map<string, string>();
  vi.stubGlobal("window", {
    localStorage: {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => storage.set(key, value),
    },
  });
  try {
    vi.resetModules();
    const before = await import("./appChatStore");
    const { useComposerDraftStore: composer } = await import("./composerDraftStore");
    using subscriptions = new DisposableStack();
    subscriptions.defer(before.subscribeAppChatPromotions());
    composer
      .getState()
      .setLogicalProjectDraftThreadId(
        "restart",
        { environmentId: local.environmentId, projectId },
        draftId,
        { threadId: local.threadId, originApp: appKey },
      );
    before.rememberAppChatForRoute(appKey, { kind: "draft", draftId });
    composer.getState().markDraftThreadPromoting(draftId, local);
    composer.getState().finalizePromotedDraftThread(draftId);
    expect(composer.getState().getDraftSession(draftId)).toBeNull();
    before.rememberAppChatForRoute(appKey, { kind: "server", threadRef: remote });
    for (const ref of [local, remote]) {
      threadShells.set(`${ref.environmentId}:${ref.threadId}`, {
        originApp: appKey,
        archivedAt: null,
      });
    }
    vi.resetModules();
    const after = await import("./appChatStore");
    for (const ref of [local, remote]) {
      const navigate = vi.fn();
      const handleNewThread = vi.fn();
      await after.showAppChat({
        appKey,
        router: { navigate } as never,
        projectRef: { environmentId: ref.environmentId, projectId: "project" } as never,
        handleNewThread,
      });
      expect(navigate).toHaveBeenCalledExactlyOnceWith({
        to: "/$environmentId/$threadId",
        params: ref,
      });
      expect(handleNewThread).not.toHaveBeenCalled();
    }
  } finally {
    vi.unstubAllGlobals();
  }
});

it("keeps the original binding through a disconnect and respects a newer explicit draft", async () => {
  const appKey = "saved-clips";
  const environmentId = EnvironmentId.make("local");
  const threadRef = { environmentId, threadId: ThreadId.make("omitted") };
  const navigate = vi.fn();
  const handleNewThread = vi.fn();
  const input = {
    appKey,
    currentChat: null,
    projectRef: { environmentId, projectId: "project" } as never,
    router: { navigate } as never,
    handleNewThread,
  };
  rememberAppChatForRoute(appKey, { kind: "server", threadRef });
  const live = { originApp: appKey, archivedAt: null };
  resolveThread.mockResolvedValueOnce(undefined).mockResolvedValueOnce(live);
  await reopenAppChat(input);
  expect(navigate).not.toHaveBeenCalled();
  expect(handleNewThread).not.toHaveBeenCalled();
  await reopenAppChat(input);
  expect(navigate).toHaveBeenCalledExactlyOnceWith({
    to: "/$environmentId/$threadId",
    params: threadRef,
  });
  navigate.mockClear();
  const pending = Promise.withResolvers<typeof live>();
  resolveThread.mockReturnValueOnce(pending.promise);
  const reopening = reopenAppChat(input);
  const draftId = DraftId.make("newer");
  useComposerDraftStore
    .getState()
    .setLogicalProjectDraftThreadId("newer", { environmentId, projectId }, draftId, {
      originApp: appKey,
    });
  rememberAppChatForRoute(appKey, { kind: "draft", draftId });
  pending.resolve(live);
  await reopening;
  expect(navigate).not.toHaveBeenCalled();
  await reopenAppChat(input);
  expect(navigate).toHaveBeenCalledExactlyOnceWith({ to: "/draft/$draftId", params: { draftId } });
  expect(handleNewThread).not.toHaveBeenCalled();
});

it("starts a new draft immediately after discard without looking up its reserved thread", async () => {
  const appKey = "discarded-calendar";
  const projectRef = { environmentId: EnvironmentId.make("local"), projectId };
  const draftId = DraftId.make("discarded");
  const drafts = useComposerDraftStore.getState();
  drafts.setLogicalProjectDraftThreadId("discarded", projectRef, draftId, { originApp: appKey });
  rememberAppChatForRoute(appKey, { kind: "draft", draftId });
  drafts.clearDraftThread(draftId);
  resolveThread.mockClear();
  const handleNewThread = vi.fn();
  const navigate = vi.fn();
  await reopenAppChat({
    appKey,
    currentChat: null,
    projectRef,
    router: { navigate } as never,
    handleNewThread,
  });
  expect(resolveThread).not.toHaveBeenCalled();
  expect(navigate).not.toHaveBeenCalled();
  expect(handleNewThread).toHaveBeenCalledExactlyOnceWith(projectRef, {
    fresh: true,
    originApp: appKey,
  });
});
