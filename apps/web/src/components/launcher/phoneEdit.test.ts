import { beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import {
  CommandId,
  EnvironmentId,
  MessageId,
  ProjectId,
  ProviderInstanceId,
  ThreadId,
} from "@t3tools/contracts";
import type { AnyRouter } from "@tanstack/react-router";
import { resetPhoneEditLedgerForTests, startPhoneEdit, type PhoneEditDeps } from "./phoneEdit";

const router = {} as AnyRouter;
const envId = EnvironmentId.make("local");
const providerId = ProviderInstanceId.make("replay");
const FIXED_NOW = 1_700_000_000_000;
const DEADLINE = FIXED_NOW + 30_000;

type Shell = NonNullable<ReturnType<PhoneEditDeps["readShell"]>>;

function makeShell(
  threadId: ThreadId,
  options: {
    runtimeMode?: "auto" | "approval-required";
    activeRunId?: string | null;
  } = {},
): Shell {
  const { runtimeMode = "auto", activeRunId = null } = options;
  return {
    id: threadId,
    environmentId: envId,
    projectId: ProjectId.make("proj-1"),
    worktreePath: null,
    linkOrigin: null,
    delegatedFrom: null,
    interactionMode: "default",
    runtimeMode,
    runtime: {
      activeRunId,
      status: activeRunId ? "running" : "idle",
      phase: activeRunId ? "running" : "idle",
    },
    source: { activeRunId },
    hasPendingApprovals: false,
    hasPendingUserInput: false,
    modelSelection: { instanceId: providerId, model: "replay-1" },
    updatedAt: "2026-12-22T12:00:00.000Z",
    archivedAt: null,
  } as unknown as Shell;
}

function makeHarness() {
  const shells = new Map<string, Shell>();
  const launches = new Map<string, { editor: string }>();
  const threadMessages = new Set<string>();
  let messageSeq = 0;
  let commandSeq = 0;
  const createThread = vi.fn<PhoneEditDeps["createThread"]>();
  const sendTurn = vi.fn<PhoneEditDeps["sendTurn"]>(async () => {});
  const registerBackground = vi.fn<PhoneEditDeps["registerBackground"]>();
  const clearBackground = vi.fn<PhoneEditDeps["clearBackground"]>();
  const buildAppViewContext = vi.fn<PhoneEditDeps["buildAppViewContext"]>(
    () =>
      ({
        reference: "[app-view]",
        record: { kind: "app-view", payload: { appId: "excalidraw" } },
      }) as unknown as ReturnType<PhoneEditDeps["buildAppViewContext"]>,
  );

  const selection = { instanceId: providerId, model: "replay-1" };
  let choice: ReturnType<PhoneEditDeps["resolveModelChoice"]> = {
    status: "ready",
    selection,
  };
  let exploring = false;

  const clearSetupApproval = vi.fn();
  const watchSetupCancellation = vi.fn();
  const deps: Partial<PhoneEditDeps> = {
    now: () => FIXED_NOW,
    getLocalEnvironmentId: () => envId,
    getPrimaryEnvironmentId: () => envId,
    waitForLocalEnvironment: async () => envId,
    getServerConfig: () => ({}) as NonNullable<ReturnType<PhoneEditDeps["getServerConfig"]>>,
    waitForServerConfig: async () => {},
    isExploringWithoutAI: () => exploring,
    readShell: (ref) => shells.get(scopedThreadKey(ref)) ?? null,
    readShells: () => [...shells.values()],
    waitForShell: async (ref) => shells.has(scopedThreadKey(ref)),
    readLaunch: (key) => launches.get(key) as ReturnType<PhoneEditDeps["readLaunch"]>,
    rememberLaunch: (key, launch) => {
      if ("editor" in launch) launches.set(key, launch);
    },
    isAppInstalled: () => true,
    findSourceEditor: (id) =>
      id === "excalidraw"
        ? ({ id: "excalidraw", name: "Excalidraw" } as ReturnType<
            PhoneEditDeps["findSourceEditor"]
          >)
        : id === "t3"
          ? ({ id: "t3", name: "T3 Code" } as ReturnType<PhoneEditDeps["findSourceEditor"]>)
          : undefined,
    isEditorBusy: () => false,
    resolveModelChoice: () => choice,
    hasThreadMessage: (ref, messageId) =>
      threadMessages.has(`${scopedThreadKey(ref)}:${messageId}`),
    createThread,
    sendTurn,
    registerBackground,
    clearBackground,
    clearSetupApproval,
    watchSetupCancellation,
    buildAppViewContext,
    createMessageId: () => MessageId.make(`msg-${++messageSeq}`),
    createCommandId: () => CommandId.make(`cmd-${++commandSeq}`),
  };

  return {
    deps,
    shells,
    launches,
    threadMessages,
    createThread,
    sendTurn,
    registerBackground,
    clearBackground,
    clearSetupApproval,
    watchSetupCancellation,
    buildAppViewContext,
    selection,
    setChoice(next: ReturnType<PhoneEditDeps["resolveModelChoice"]>) {
      choice = next;
    },
    setExploring(next: boolean) {
      exploring = next;
    },
  };
}

describe("startPhoneEdit", () => {
  beforeEach(() => {
    resetPhoneEditLedgerForTests();
  });

  it("fails clearly without creating a chat when Mac is signed out or account selection is ambiguous", async () => {
    const h = makeHarness();
    h.setChoice({ status: "sign_in" });
    const signedOut = await startPhoneEdit(
      router,
      {
        input: { id: "excalidraw", version: "v1", prompt: "Make it pink" },
        deadline: DEADLINE,
      },
      h.deps,
    );
    expect(signedOut).toEqual({
      errorReason: "unavailable",
      errorDetail: "Sign in to an AI provider on your Mac to edit apps.",
    });

    h.setChoice({ status: "choose_account" });
    const ambiguous = await startPhoneEdit(
      router,
      {
        input: { id: "excalidraw", version: "v1", prompt: "Make it pink" },
        deadline: DEADLINE,
      },
      h.deps,
    );
    expect(ambiguous).toEqual({
      errorReason: "unavailable",
      errorDetail: "Choose an AI account on your Mac before editing from your phone.",
    });
    expect(h.createThread).not.toHaveBeenCalled();
    expect(h.sendTurn).not.toHaveBeenCalled();
  });

  it("refuses with busy when another turn is active in the app chat on the Mac", async () => {
    const h = makeHarness();
    const threadId = ThreadId.make("mac-active-excalidraw");
    const key = scopedThreadKey({ environmentId: envId, threadId });
    h.shells.set(key, makeShell(threadId, { activeRunId: "run-mac-1" }));
    h.launches.set(key, { editor: "excalidraw" });

    const result = await startPhoneEdit(
      router,
      {
        input: { id: "excalidraw", version: "v1", prompt: "Change canvas color" },
        deadline: DEADLINE,
      },
      h.deps,
    );
    expect(result).toEqual({
      errorReason: "busy",
      errorDetail:
        "Excalidraw is already busy on your Mac. Wait for that turn to finish and try again.",
    });
    expect(h.sendTurn).not.toHaveBeenCalled();
  });

  it("persists thread/message/command IDs before dispatch so a lost acknowledgement reconciles without a second turn", async () => {
    const h = makeHarness();
    const threadId = ThreadId.make("bg-excalidraw");
    const key = scopedThreadKey({ environmentId: envId, threadId });
    h.createThread.mockImplementation(async () => {
      h.shells.set(key, makeShell(threadId));
      return { environmentId: envId, threadId };
    });

    // First attempt: server accepted msg-1, but acknowledgement was lost (sendTurn rejects).
    h.sendTurn.mockImplementationOnce(async (_ref, _text, _context, install) => {
      h.threadMessages.add(`${key}:${install?.messageId}`);
      throw new Error("socket closed before ack");
    });

    const request = {
      input: {
        id: "excalidraw",
        version: "v1",
        prompt: "Make the background pink",
        requestId: "req-lost-ack-1",
        viewport: { theme: "light" as const, width: 393, height: 852 },
      },
      deadline: DEADLINE,
    };

    const first = await startPhoneEdit(router, request, h.deps);
    expect(first).toEqual({ errorReason: "failed", errorDetail: "socket closed before ack" });
    expect(h.sendTurn).toHaveBeenCalledTimes(1);

    // Retry with same requestId reconciles against durable thread and does NOT send a second turn.
    const retry = await startPhoneEdit(router, request, h.deps);
    expect(retry).toEqual({ threadId, messageId: "msg-1" });
    expect(h.sendTurn).toHaveBeenCalledTimes(1);

    // Reusing the same requestId for a different prompt is rejected.
    const reused = await startPhoneEdit(
      router,
      {
        ...request,
        input: { ...request.input, prompt: "Different prompt" },
      },
      h.deps,
    );
    expect(reused).toMatchObject({ errorReason: "failed" });
    expect(h.sendTurn).toHaveBeenCalledTimes(1);
  });

  it("reuses the exact same messageId and commandId when retrying a dispatch that never reached the server", async () => {
    const h = makeHarness();
    const threadId = ThreadId.make("bg-retry");
    const key = scopedThreadKey({ environmentId: envId, threadId });
    h.createThread.mockImplementation(async () => {
      h.shells.set(key, makeShell(threadId));
      return { environmentId: envId, threadId };
    });
    h.sendTurn.mockRejectedValueOnce(new Error("offline")).mockResolvedValueOnce(undefined);

    const request = {
      input: {
        id: "excalidraw",
        version: "v1",
        prompt: "Add grid lines",
        requestId: "req-retry-cmd",
      },
      deadline: DEADLINE,
    };
    await startPhoneEdit(router, request, h.deps);
    const second = await startPhoneEdit(router, request, h.deps);
    expect(second).toEqual({ threadId, messageId: "msg-1" });
    expect(h.sendTurn).toHaveBeenCalledTimes(2);
    expect(h.sendTurn.mock.calls[0]?.[3]).toMatchObject({
      messageId: "msg-1",
      commandId: "cmd-1",
      creationSource: "mobile",
    });
    expect(h.sendTurn.mock.calls[1]?.[3]).toMatchObject({
      messageId: "msg-1",
      commandId: "cmd-1",
      creationSource: "mobile",
    });
  });

  it("serializes same-app edits while allowing two different apps to edit concurrently", async () => {
    const h = makeHarness();
    const excalidrawGate = Promise.withResolvers<void>();
    const events: string[] = [];

    h.createThread.mockImplementation(async (name: string) => {
      const id = ThreadId.make(name === "Excalidraw" ? "bg-ex" : "bg-t3");
      h.shells.set(scopedThreadKey({ environmentId: envId, threadId: id }), makeShell(id));
      return { environmentId: envId, threadId: id };
    });
    h.sendTurn.mockImplementation(async (ref, text) => {
      events.push(`start:${ref.threadId}:${text.slice(0, 6)}`);
      if (ref.threadId === "bg-ex" && text.startsWith("first")) {
        await excalidrawGate.promise;
      }
      events.push(`end:${ref.threadId}:${text.slice(0, 6)}`);
    });

    const p1 = startPhoneEdit(
      router,
      {
        input: { id: "excalidraw", version: "v1", prompt: "first excalidraw" },
        deadline: DEADLINE,
      },
      h.deps,
    );
    const p2 = startPhoneEdit(
      router,
      {
        input: { id: "excalidraw", version: "v1", prompt: "second excalidraw" },
        deadline: DEADLINE,
      },
      h.deps,
    );
    const p3 = startPhoneEdit(
      router,
      { input: { id: "t3", version: "v1", prompt: "concurrent t3" }, deadline: DEADLINE },
      h.deps,
    );

    const r3 = await p3;
    expect(r3).toMatchObject({ threadId: "bg-t3" });
    expect(events).toContain("end:bg-t3:concur");
    expect(events.some((e) => e.includes("second"))).toBe(false);

    excalidrawGate.resolve();
    const [r1, r2] = await Promise.all([p1, p2]);
    expect(r1).toMatchObject({ threadId: "bg-ex" });
    expect(r2).toMatchObject({ threadId: "bg-ex" });
    expect(events.indexOf("end:bg-ex:first ")).toBeLessThan(events.indexOf("start:bg-ex:second"));
  });

  it("clears setupApprovalToken immediately on signed-out or failed send and watches cancellation on success", async () => {
    const h = makeHarness();
    const threadId = ThreadId.make("bg-thread-1");
    const key = scopedThreadKey({ environmentId: envId, threadId });
    h.createThread.mockImplementation(async () => {
      h.shells.set(key, makeShell(threadId));
      return { environmentId: envId, threadId };
    });
    h.setChoice({ status: "sign_in" });
    const signedOut = await startPhoneEdit(
      router,
      {
        input: {
          id: "excalidraw",
          version: "v1",
          prompt: "Need setup",
          setupApprovalToken: "tok-signed-out",
        },
        deadline: DEADLINE,
      },
      h.deps,
    );
    expect(signedOut).toMatchObject({ errorReason: "unavailable" });
    expect(h.clearSetupApproval).toHaveBeenCalledWith("tok-signed-out");

    h.setChoice({
      status: "ready",
      selection: h.selection,
    });
    h.sendTurn.mockRejectedValueOnce(new Error("transport failed"));
    const failedSend = await startPhoneEdit(
      router,
      {
        input: {
          id: "excalidraw",
          version: "v1",
          prompt: "Need setup fail",
          setupApprovalToken: "tok-failed-send",
        },
        deadline: DEADLINE,
      },
      h.deps,
    );
    expect(failedSend).toMatchObject({ errorReason: "failed" });
    expect(h.clearSetupApproval).toHaveBeenCalledWith("tok-failed-send");

    h.sendTurn.mockResolvedValueOnce(undefined);
    const ok = await startPhoneEdit(
      router,
      {
        input: {
          id: "excalidraw",
          version: "v1",
          prompt: "Need setup ok",
          setupApprovalToken: "tok-ok",
        },
        deadline: DEADLINE,
      },
      h.deps,
    );
    expect(ok).toMatchObject({ threadId: "bg-thread-1", messageId: "msg-2" });
    expect(h.registerBackground).toHaveBeenCalledWith(
      key,
      expect.objectContaining({
        appId: "excalidraw",
        messageId: "msg-2",
        setupApprovalToken: "tok-ok",
      }),
    );
    expect(h.watchSetupCancellation).toHaveBeenCalledWith(
      expect.objectContaining({ threadId: "bg-thread-1" }),
      "msg-2",
      "tok-ok",
    );
  });
});
