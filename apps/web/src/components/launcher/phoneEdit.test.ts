import { describe, expect, it, vi } from "vite-plus/test";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import {
  EnvironmentId,
  MessageId,
  ProjectId,
  ProviderInstanceId,
  ThreadId,
} from "@t3tools/contracts";
import type { AnyRouter } from "@tanstack/react-router";
import { startPhoneEdit, type PhoneEditDeps } from "./phoneEdit";

const router = {} as AnyRouter;
const envId = EnvironmentId.make("local");
const providerId = ProviderInstanceId.make("replay");
const FIXED_NOW = 1_700_000_000_000;
const DEADLINE = FIXED_NOW + 30_000;

type Shell = NonNullable<ReturnType<PhoneEditDeps["readShell"]>>;

function makeShell(threadId: ThreadId, runtimeMode: "auto" | "approval-required" = "auto"): Shell {
  return {
    id: threadId,
    environmentId: envId,
    projectId: ProjectId.make("proj-1"),
    worktreePath: null,
    linkOrigin: null,
    delegatedFrom: null,
    interactionMode: "default",
    runtimeMode,
    modelSelection: { instanceId: providerId, model: "replay-1" },
    updatedAt: "2026-12-22T12:00:00.000Z",
    archivedAt: null,
  } as unknown as Shell;
}

function makeHarness() {
  const shells = new Map<string, Shell>();
  const launches = new Map<string, { editor: string }>();
  let messageSeq = 0;
  const createThread = vi.fn<PhoneEditDeps["createThread"]>();
  const sendTurn = vi.fn<PhoneEditDeps["sendTurn"]>(async () => {});
  const registerBackground = vi.fn<PhoneEditDeps["registerBackground"]>();
  const buildAppViewContext = vi.fn<PhoneEditDeps["buildAppViewContext"]>(
    () =>
      ({
        reference: "[app-view]",
        record: { kind: "app-view", payload: { appId: "excalidraw" } },
      }) as unknown as ReturnType<PhoneEditDeps["buildAppViewContext"]>,
  );

  const selection = { instanceId: providerId, model: "replay-1" };
  let choice: { readonly selection: typeof selection } | undefined = { selection };
  let exploring = false;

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
    createThread,
    sendTurn,
    registerBackground,
    buildAppViewContext,
    createMessageId: () => MessageId.make(`msg-${++messageSeq}`),
  };

  return {
    deps,
    shells,
    createThread,
    sendTurn,
    registerBackground,
    buildAppViewContext,
    selection,
    setChoice(next: typeof choice) {
      choice = next;
    },
    setExploring(next: boolean) {
      exploring = next;
    },
  };
}

describe("startPhoneEdit", () => {
  it("fails clearly without creating a chat when Mac is signed out of AI providers", async () => {
    const h = makeHarness();
    h.setChoice(undefined);
    const result = await startPhoneEdit(
      router,
      {
        input: { id: "excalidraw", version: "v1", prompt: "Make it pink" },
        deadline: DEADLINE,
      },
      h.deps,
    );
    expect(result).toEqual({
      errorReason: "unavailable",
      errorDetail: "Sign in to an AI provider on your Mac to edit apps.",
    });
    expect(h.createThread).not.toHaveBeenCalled();
    expect(h.sendTurn).not.toHaveBeenCalled();
  });

  it("starts a background edit with viewport context, never switches Mac UI, and deduplicates retries by requestId", async () => {
    const h = makeHarness();
    const threadId = ThreadId.make("bg-excalidraw");
    h.createThread.mockImplementation(async () => {
      h.shells.set(scopedThreadKey({ environmentId: envId, threadId }), makeShell(threadId));
      return { environmentId: envId, threadId };
    });

    const request = {
      input: {
        id: "excalidraw",
        version: "v1",
        prompt: "Make the background pink",
        requestId: "req-idempotent-1",
        viewport: { theme: "light", width: 393, height: 852 },
      },
      deadline: DEADLINE,
    };

    const first = await startPhoneEdit(router, request, h.deps);
    expect(first).toEqual({ threadId, messageId: expect.any(String) });
    expect(h.createThread).toHaveBeenCalledWith("Excalidraw", null, {
      editor: "excalidraw",
      background: true,
      environmentId: envId,
      modelSelection: h.selection,
    });
    expect(h.registerBackground).toHaveBeenCalledWith(
      scopedThreadKey({ environmentId: envId, threadId }),
      {
        appId: "excalidraw",
        expectedVersion: "v1",
        viewport: { theme: "light", width: 393, height: 852 },
      },
    );
    expect(h.buildAppViewContext).toHaveBeenCalledWith(
      "Make the background pink",
      null,
      scopedThreadKey({ environmentId: envId, threadId }),
      expect.any(Set),
      expect.objectContaining({
        phoneViewport: { theme: "light", width: 393, height: 852 },
      }),
    );

    const retry = await startPhoneEdit(router, request, h.deps);
    expect(retry).toEqual(first);
    expect(h.sendTurn).toHaveBeenCalledTimes(1);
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
});
