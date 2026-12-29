import { beforeEach, expect, it, vi } from "vite-plus/test";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import {
  EnvironmentId,
  ThreadId,
  RunId,
  MessageId,
  ProjectId,
} from "@t3tools/contracts/baseSchemas";
import { showThreadTab, useLauncherThreads } from "~/launcherThreadTabs";
import { appViewContextForSend } from "~/lib/appViewContext";
import { projectUserMessageForProvider } from "@t3tools/shared/composerContextReferences";
import { editorFeatureTarget } from "./editorFeatureRequest";
import { prepareAttachedSource, setVisibleAppSetting } from "./prepareAttachedSource";
import { latestSourceTurn, preparedSourceWorkspace, sourceBaseline } from "./sourceTurn";

const state = vi.hoisted(() => ({
  app: "",
  scratch: true,
  source: vi.fn(),
  shell: vi.fn(),
  local: vi.fn(),
}));
vi.mock("./sourceClient", () => ({ hasSource: true, hasT3: true, source: state.source }));
vi.mock("./library", () => ({
  t3App: { id: "t3", name: "T3" },
  activeEditorChat: () => state.app,
  visibleChatEditor: () => state.app,
  subscribeActiveEditor: () => () => {},
}));
vi.mock("~/composerDraftStore", () => ({}));
vi.mock("~/state/entities", () => ({
  readThreadShell: state.shell,
  readProject: () => ({ workspaceRoot: "/chat", isScratch: state.scratch }),
}));
vi.mock("~/rpc/atomRegistry", () => ({ appAtomRegistry: { get: state.local } }));
vi.mock("~/state/primaryEnvironment", () => ({ localEnvironmentIdAtom: {} }));
vi.mock("~/state/session", () => ({ readEnvironmentScope: () => true }));
vi.mock("@agent-native/shell", () => ({
  currentAppCaptureTarget: () => null,
  effectiveWorkspaceAppMode: () => "panel",
  peekWorkspaceAppView: () => null,
}));

const ref = { environmentId: EnvironmentId.make("local"), threadId: ThreadId.make("chat") };
const projectId = ProjectId.make("project");
const runId = RunId.make("run");
const shell = {
  projectId,
  runtime: { activeRunId: runId },
  interactionMode: "default",
  runtimeMode: "auto",
};
const request = (appId: string, message: string) => ({
  operation: "prepareSource" as const,
  appId,
  projectId,
  runId,
  messageId: MessageId.make(message),
});
const visible = () => true;
const open = (app: string) => {
  state.app = app;
  showThreadTab(scopedThreadKey(ref), `editor:${app}`, true);
};
beforeEach(() => {
  useLauncherThreads.setState(new Map(), true);
  state.scratch = true;
  state.shell.mockReturnValue(shell);
  state.local.mockReturnValue(ref.environmentId);
  state.source.mockReset();
});

it.each([
  [
    "excalidraw",
    "Simplify the More tools button on this canvas. Replace the icon with the word Options and give it 6 px rounded corners. Keep the same action and leave the drawing alone.",
  ],
  ["posthog", "Restyle the dashboard controls"],
  ["t3", "Compact T3 sidebar rows"],
  ["photocraft", "Flatten the raised buttons"],
])(
  "prepares %s in the original turn and rechecks its checkout on a follow-up",
  async (id, prompt) => {
    open(id);
    const workspace = "/managed/" + id;
    state.source
      .mockResolvedValueOnce({ workspace })
      .mockResolvedValue({ draftDigest: "", proposalStamp: "saved" });
    for (const [turn, text] of [prompt, "A little flatter"].entries()) {
      expect(editorFeatureTarget(id, text)).toBeUndefined();
      const view = appViewContextForSend(text, null, "chat", new Set(), {
        editor: { id, name: id, source: false, canPrepareSource: true },
      })!;
      expect(view.record.payload).toMatchObject({ appId: id, sourceEditor: "attached" });
      const projected = projectUserMessageForProvider({
        text: text + " " + view.reference,
        context: { version: 1, records: [view.record] },
      });
      expect(projected).toContain("agent_native_prepare_source");
      const input = { ...request(id, id + turn), runId: RunId.make("run:" + turn) };
      state.shell.mockReturnValue({
        ...shell,
        worktreePath: id === "excalidraw" ? "/chat/drawing" : null,
        runtime: { activeRunId: input.runId },
      });
      expect(await prepareAttachedSource(ref, input, visible)).toEqual({ workspace });
      expect(await prepareAttachedSource(ref, input, visible)).toEqual({ workspace });
      expect(latestSourceTurn(id, workspace, ref.threadId)?.messageId).toBe(input.messageId);
      expect(latestSourceTurn(id, workspace, "other-chat")).toBeNull();
      expect(sourceBaseline(input.messageId, id, workspace)).toMatchObject({
        digest: "",
        stamp: "saved",
      });
    }
    expect(state.source.mock.calls.map(([input]) => input)).toEqual([
      id === "t3" ? { action: "prepare" } : { action: "editorPrepare", id, authorized: true },
      {
        action: "sourceDraft",
        id,
        workspace,
        ...(id !== "t3" && { chatSave: { thread: scopedThreadKey(ref) } }),
      },
      {
        action: "sourceDraft",
        id,
        workspace,
        ...(id !== "t3" && { chatSave: { thread: scopedThreadKey(ref) } }),
      },
    ]);
  },
);

it("retains content tools and does not acquire source just by attaching a board", () => {
  const view = appViewContextForSend("Draw a circle", null, "board", new Set(), {
    editor: {
      id: "excalidraw",
      name: "Excalidraw",
      source: false,
      canPrepareSource: true,
      prepareCreateTarget: () => ({ target: "board", activate: vi.fn() }),
    },
  });
  expect(view?.record.payload).toMatchObject({
    createTarget: "board",
    note: expect.stringContaining("agent_native_create_content"),
  });
  expect(state.source).not.toHaveBeenCalled();
});

it("keeps the exact interrupted digest for a same-chat save retry", async () => {
  open("squoosh");
  const workspace = "/managed/squoosh";
  state.source
    .mockResolvedValueOnce({ workspace })
    .mockResolvedValueOnce({ draftDigest: "original", interruptedSave: true });
  const input = request(state.app, "finish");
  expect(await prepareAttachedSource(ref, input, visible)).toEqual({
    workspace,
    interruptedSave: true,
  });
  expect(sourceBaseline(input.messageId, state.app, workspace)).toMatchObject({
    digest: "original",
    interruptedSave: true,
  });
});

it("keeps cancellation final for the message and leaves existing work alone on retry", async () => {
  open("figcraft");
  const cancelled = request(state.app, "cancel");
  state.source.mockResolvedValueOnce({ setupIssue: "cancelled" });
  expect(await prepareAttachedSource(ref, cancelled, visible)).toEqual({ reason: "cancelled" });
  expect(await prepareAttachedSource(ref, cancelled, visible)).toEqual({ reason: "cancelled" });
  expect(state.source).toHaveBeenCalledOnce();
  state.source
    .mockResolvedValueOnce({ workspace: "/managed/figcraft" })
    .mockResolvedValueOnce({ draftDigest: "older" });
  expect(await prepareAttachedSource(ref, request(state.app, "retry"), visible)).toEqual({
    reason: "dirty",
  });
  expect(preparedSourceWorkspace("retry", state.app)).toBeNull();
});

it("refuses the wrong editor, project, run, environment, mode and a competing conversation", async () => {
  open("figcraft");
  const input = request(state.app, "guarded");
  expect(await prepareAttachedSource(ref, input, () => false)).toEqual({ reason: "stale" });
  expect(await prepareAttachedSource(ref, { ...input, appId: "t3" }, visible)).toEqual({
    reason: "stale",
  });
  for (const change of [
    { projectId: "other" },
    { runtime: null },
    { interactionMode: "plan" },
    { runtimeMode: "approval-required" },
    { worktreePath: "/other" },
  ]) {
    state.shell.mockReturnValueOnce({ ...shell, ...change });
    expect(await prepareAttachedSource(ref, input, visible)).toEqual({ reason: "stale" });
  }
  state.scratch = false;
  state.shell.mockReturnValueOnce({ ...shell, worktreePath: "/chat/branch" });
  expect(await prepareAttachedSource(ref, input, visible)).toEqual({ reason: "stale" });
  state.scratch = true;
  state.local.mockReturnValueOnce("remote");
  expect(await prepareAttachedSource(ref, input, visible)).toEqual({ reason: "stale" });
  showThreadTab(
    scopedThreadKey({ ...ref, threadId: ThreadId.make("second") }),
    "editor:figcraft",
    true,
  );
  expect(await prepareAttachedSource(ref, input, visible)).toEqual({ reason: "busy" });
  expect(state.source).not.toHaveBeenCalled();
});

it("does not acquire a checkout after the active tab changes during setup", async () => {
  open("figcraft");
  state.source.mockResolvedValueOnce({ workspace: "/managed/figcraft" });
  const pending = prepareAttachedSource(ref, request(state.app, "switched"), visible);
  open("t3");
  expect(await pending).toEqual({ reason: "stale" });
  expect(state.source).toHaveBeenCalledOnce();
  expect(preparedSourceWorkspace("switched", "figcraft")).toBeNull();
});

// A fresh board chat per case. Earlier cases prepared Excalidraw for `ref`, and only this chat runs.
const boardChat = (name: string) => {
  const board = { ...ref, threadId: ThreadId.make(name) };
  state.app = "excalidraw";
  showThreadTab(scopedThreadKey(board), "editor:excalidraw", true);
  state.shell.mockImplementation((chat: { threadId: string }) =>
    chat.threadId === board.threadId ? shell : { ...shell, runtime: null },
  );
  return board;
};

it("waits through a mod install with a second idle board chat open, then prepares the visible board", async () => {
  const board = boardChat("board-install");
  showThreadTab(
    scopedThreadKey({ ...ref, threadId: ThreadId.make("idle-board-chat") }),
    "editor:excalidraw",
    false,
  );
  const install = Promise.withResolvers<{ workspace: string }>();
  state.source
    .mockReturnValueOnce(install.promise)
    .mockResolvedValue({ draftDigest: "", proposalStamp: "saved" });
  const pending = prepareAttachedSource(board, request("excalidraw", "toolbar"), visible);
  install.resolve({ workspace: "/managed/excalidraw" });
  expect(await pending).toEqual({ workspace: "/managed/excalidraw" });
  expect(state.source.mock.calls.map(([input]) => input)).toEqual([
    { action: "editorPrepare", id: "excalidraw", authorized: true },
    {
      action: "sourceDraft",
      id: "excalidraw",
      workspace: "/managed/excalidraw",
      chatSave: { thread: scopedThreadKey(board) },
    },
  ]);
});

it("reports a refused prepare as failed setup, not a missing editor, and does not retry it", async () => {
  const board = boardChat("board-refused");
  state.source.mockRejectedValueOnce(new Error("A mod is being installed for this app."));
  const input = request("excalidraw", "refused");
  expect(await prepareAttachedSource(board, input, visible)).toEqual({ reason: "failed" });
  expect(await prepareAttachedSource(board, input, visible)).toEqual({ reason: "failed" });
  expect(state.source).toHaveBeenCalledOnce();
});

it("does not prepare a board the person left while its install was finishing", async () => {
  const board = boardChat("board-left");
  const install = Promise.withResolvers<{ workspace: string }>();
  state.source.mockReturnValueOnce(install.promise);
  const pending = prepareAttachedSource(board, request("excalidraw", "left"), visible);
  showThreadTab(scopedThreadKey(board), "editor:figcraft", true);
  install.resolve({ workspace: "/managed/excalidraw" });
  expect(await pending).toEqual({ reason: "stale" });
  expect(state.source).toHaveBeenCalledOnce();
  expect(preparedSourceWorkspace("left", "excalidraw")).toBeNull();
});

it("finishes a long setup after the person looks at another window or chat", async () => {
  const board = boardChat("board-away");
  const install = Promise.withResolvers<{ workspace: string }>();
  state.source
    .mockReturnValueOnce(install.promise)
    .mockResolvedValue({ draftDigest: "", proposalStamp: "saved" });
  let onScreen = true;
  const pending = prepareAttachedSource(board, request("excalidraw", "away"), () => onScreen);
  onScreen = false;
  state.app = "figcraft";
  install.resolve({ workspace: "/managed/excalidraw" });
  expect(await pending).toEqual({ workspace: "/managed/excalidraw" });
  expect(preparedSourceWorkspace("away", "excalidraw")).toBe("/managed/excalidraw");
  // Starting one still needs this chat on screen.
  expect(await prepareAttachedSource(board, request("excalidraw", "hidden"), () => false)).toEqual({
    reason: "stale",
  });
});

it("keeps a Hex setting bound to the same visible turn through readback", async () => {
  const input = {
    operation: "setAppSetting",
    runId,
    change: { app: "hex", setting: "soundEffects", value: false },
  } as const;
  let shown = true;
  const request = () => setVisibleAppSetting(ref, input, () => shown);
  open("plannotator");
  expect(await request()).toBe(false);
  expect(state.source).not.toHaveBeenCalled();
  open("hex");
  const pending = Promise.withResolvers<{ applied: boolean }>();
  state.source.mockReturnValueOnce(pending.promise);
  const result = request();
  expect(state.source).toHaveBeenCalledWith(
    { action: "setAppSetting", id: "hex", change: input.change },
    undefined,
    expect.any(Function),
  );
  const verify = state.source.mock.calls[0]![2] as () => boolean;
  expect(verify()).toBe(true);
  shown = false;
  expect(verify()).toBe(false);
  shown = true;
  state.shell.mockReturnValueOnce({ ...shell, source: { latestRunStopRequested: true } });
  expect(verify()).toBe(false);
  state.shell.mockReturnValueOnce({ ...shell, runtime: { activeRunId: "other" } });
  expect(verify()).toBe(false);
  open("plannotator");
  expect(verify()).toBe(false);
  open("hex");
  expect(verify()).toBe(false);
  pending.resolve({ applied: false });
  expect(await result).toBe(false);
  open("hex");
  state.source.mockResolvedValueOnce({ applied: false }).mockResolvedValueOnce({ applied: true });
  expect(await request()).toBe(false);
  expect(await request()).toBe(true);
});

it("only changes a setting for this run's visible local app tab", async () => {
  const input = {
    operation: "setAppSetting",
    runId,
    change: { app: "plannotator", setting: "textSize", value: 19 },
  } as const;
  const set = (shown = true) => setVisibleAppSetting(ref, input, () => shown);
  open("plannotator");
  state.source.mockResolvedValue({ applied: true });
  state.shell.mockReturnValueOnce({ ...shell, worktreePath: "/work/plan" });
  expect(await set()).toBe(false);
  state.shell.mockReturnValue({ ...shell, worktreePath: "/chat/plan" });
  expect(await set(false)).toBe(false);
  state.local.mockReturnValueOnce("remote");
  expect(await set()).toBe(false);
  state.shell.mockReturnValueOnce({ ...shell, runtime: { activeRunId: "new-run" } });
  expect(await set()).toBe(false);
  state.shell.mockReturnValueOnce({ ...shell, runtimeMode: "approval-required" });
  expect(await set()).toBe(false);
  state.app = "figcraft";
  expect(await set()).toBe(false);
  open("figcraft");
  state.app = "plannotator";
  expect(await set()).toBe(false);
  expect(state.source).not.toHaveBeenCalled();
  open("plannotator");
  expect(await set()).toBe(true);
  expect(state.source).toHaveBeenCalledExactlyOnceWith({
    action: "setAppSetting",
    change: input.change,
  });
  state.source.mockResolvedValueOnce({ applied: false });
  expect(await set()).toBe(false);
});

it("refuses a setup deferred past the person's return when the editor on screen changed", async () => {
  open("deckcraft");
  // Back on the chat, but the pane now shows another editor: nothing is prepared or changed.
  state.app = "squoosh";
  expect(await prepareAttachedSource(ref, request("deckcraft", "m-1"), visible)).toEqual({
    reason: "stale",
  });
  expect(state.source).not.toHaveBeenCalled();
});

it("refuses a setup deferred past the person's return when the chat left the editor tab", async () => {
  open("deckcraft");
  showThreadTab(scopedThreadKey(ref), "editor:squoosh", true);
  expect(await prepareAttachedSource(ref, request("deckcraft", "m-1"), visible)).toEqual({
    reason: "stale",
  });
  expect(state.source).not.toHaveBeenCalled();
});

it("prepares the original editor once the person is back, without touching any other app", async () => {
  open("deckcraft");
  state.source
    .mockResolvedValueOnce({ workspace: "/managed/deckcraft" })
    .mockResolvedValue({ draftDigest: "", proposalStamp: "saved" });
  let onScreen = false;
  const hidden = await prepareAttachedSource(ref, request("deckcraft", "m-2"), () => onScreen);
  expect(hidden).toEqual({ reason: "stale" });
  expect(state.source).not.toHaveBeenCalled();
  onScreen = true;
  expect(
    await prepareAttachedSource(ref, request("deckcraft", "m-2"), () => onScreen),
  ).toMatchObject({ workspace: expect.any(String) });
  for (const call of state.source.mock.calls)
    expect(JSON.stringify(call)).not.toMatch(/squoosh|openslide/);
});
