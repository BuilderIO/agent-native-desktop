import { expect, it, vi } from "vite-plus/test";
import { EnvironmentId } from "@t3tools/contracts";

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
  readThreadLastShownApp,
  rememberThreadApp,
  readThreadIconApp,
  rememberThreadIconApp,
} from "./appChatStore";

vi.mock("./state/entities", () => ({ readThreadShell: vi.fn() }));
vi.mock("./composerDraftStore", () => ({ useComposerDraftStore: { getState: vi.fn() } }));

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
