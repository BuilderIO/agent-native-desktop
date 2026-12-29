import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { type TelemetryTrackInput } from "@t3tools/contracts/telemetry";
import { expect, it, vi } from "vite-plus/test";
import { configureDesktopAnalytics, setDesktopEventTransportForTest } from "~/lib/analytics";
import { closeConnectAi, completeConnectAi, readConnectAi } from "~/lib/connectAi";
import { confirmPublication, submitPublication } from "./publication";
import { publicationTurn } from "./publicationChat";

const fixture = vi.hoisted(() => ({
  start: vi.fn(),
  create: vi.fn(),
  stopped: false,
  editor: "figcraft",
  source: vi.fn(),
  remember: vi.fn(),
  connected: false,
  visible: false,
  auth: { status: "authenticated", profileId: "one" },
  runs: [] as { userMessageId: string; status: string }[],
  selection: { current: "local:chat" },
  model: { instanceId: "connected", model: "current" },
  saved: { instanceId: "connected", model: "saved" },
  models: [{ slug: "current", isDefault: true }, { slug: "saved" }],
}));
vi.mock("~/launcherThreadTabs", () => ({ threadSelection: fixture.selection }));
vi.mock("~/lib/appLauncher", () => ({
  exploringWithoutAI: () => !fixture.connected,
  setExploringWithoutAI: () => {
    fixture.connected = true;
  },
}));
vi.mock("~/state/shell", () => ({ environmentShell: { hasSnapshotAtom: () => "ready" } }));
vi.mock("~/state/environments", () => ({
  readEnvironment: () => ({ connection: { phase: "connected" } }),
  readPrimaryEnvironmentId: () => "local",
}));
vi.mock("~/state/entities", () => ({
  readThreadShell: () => ({
    projectId: "project",
    source: { latestRunStopRequested: fixture.stopped },
    modelSelection: fixture.model,
    runtimeMode: "approval-required",
    interactionMode: "default",
  }),
}));
vi.mock("~/state/primaryEnvironment", () => ({ localEnvironmentIdAtom: "localId" }));
vi.mock("~/state/server", () => ({ environmentServerConfigsAtom: "config" }));
vi.mock("~/state/threads", () => ({
  environmentThreadShells: { quietThreadShellAtom: () => "ready" },
  environmentThreadDetails: { quietThreadAtom: () => "detail" },
  threadEnvironment: { startTurn: "start" },
}));
vi.mock("~/rpc/atomRegistry", () => ({
  appAtomRegistry: {
    get: (atom: string) =>
      atom === "ready"
        ? true
        : atom === "localId"
          ? "local"
          : atom === "detail"
            ? { projection: { runs: fixture.runs } }
            : new Map([
                [
                  "local",
                  {
                    settings: { defaultModelSelection: fixture.model },
                    providers: [{ instanceId: "connected", models: fixture.models }],
                  },
                ],
              ]),
  },
}));
vi.mock("@t3tools/client-runtime/state/runtime", () => ({ runAtomCommand: fixture.start }));
vi.mock("~/providerInstances", () => ({
  isProviderConnected: () => true,
  isProviderInstanceHealthy: () => true,
  providerInstanceEntriesFor: () => [
    {
      instanceId: fixture.model.instanceId,
      enabled: true,
      installed: true,
      status: "ready",
      isAvailable: true,
      displayName: "Fixture",
      models: fixture.models,
      snapshot: { auth: fixture.auth },
    },
  ],
}));
vi.mock("~/composerDraftStore", () => ({
  useComposerDraftStore: {
    getState: () => ({
      stickyActiveProvider: fixture.saved.instanceId,
      stickyModelSelectionByProvider: { connected: fixture.saved },
    }),
  },
}));
vi.mock("./modJobGateway", () => ({ modJobGateway: { createThread: fixture.create } }));
vi.mock("./modAppChat", () => ({
  showEditorMention: () => {
    fixture.selection.current = "local:fresh";
    fixture.visible = true;
  },
}));
vi.mock("./sourceClient", () => ({ source: fixture.source }));
vi.mock("./sourceTurn", () => ({ rememberSourceDraft: fixture.remember }));
vi.mock("./library", () => ({
  editors: [{ id: "figcraft", name: "FigCraft" }],
  activeEditor: () => fixture.editor,
  liveTab: () => ({ app: { name: "Notes" } }),
  revealEditorChat: () => {
    fixture.visible = true;
  },
  visibleChatEditor: () => (fixture.visible ? fixture.editor : null),
}));

it("dismisses or resumes the selected change once and consumes consent only in its active turn", async () => {
  const model = { instanceId: ProviderInstanceId.make("connected"), model: "current" };
  const button = { isConnected: true } as HTMLElement;
  const prepare = () =>
    publicationTurn("figcraft", "/fixture", button, "Publish mod", () => "Prepare only");
  const dismissed = prepare();
  expect(readConnectAi()?.context).toContain("Connect AI");
  closeConnectAi();
  await dismissed;
  expect(fixture.visible).toBe(false);
  expect(fixture.remember).not.toHaveBeenCalled();
  expect(fixture.start).not.toHaveBeenCalled();

  const prepared = prepare();
  const request = readConnectAi();
  await prepare();
  expect(readConnectAi()).toBe(request);
  fixture.start.mockImplementationOnce(async (_, __, { input }) => {
    fixture.runs.push({ userMessageId: input.message.messageId, status: "completed" });
    return { _tag: "Success" };
  });
  completeConnectAi("chatgpt", { ...model, model: "saved" }, request);
  completeConnectAi("chatgpt", model, request);
  await prepared;
  expect(fixture.visible).toBe(true);
  expect(fixture.remember).toHaveBeenCalledOnce();
  expect(fixture.start).toHaveBeenCalledExactlyOnceWith(
    expect.anything(),
    "start",
    expect.objectContaining({
      input: expect.objectContaining({
        threadId: "chat",
        runtimeMode: "approval-required",
        modelSelection: model,
        message: expect.objectContaining({
          attachments: [],
          text: expect.stringMatching(/^Publish mod \[FigCraft\]\(/),
        }),
      }),
    }),
    expect.anything(),
  );
  expect(fixture.source).not.toHaveBeenCalled();

  const approved = { id: "one", status: "approved", repo: "acme/focus", revision: "a".repeat(40) };
  const publication = {
    id: "figcraft",
    action: "modPublish" as const,
    workspace: "/fixture",
    reviewedDigest: "selected",
    account: "b".repeat(64),
    repo: approved.repo,
    receiptId: approved.id,
  };
  fixture.source.mockResolvedValue({ receipt: approved });
  fixture.start.mockImplementation(async (_, __, { input }) => {
    expect(input.modelSelection).toEqual(fixture.model);
    const { messageId, context } = input.message;
    expect(context.records[0].payload.instructions).toContain(messageId);
    const run = { userMessageId: messageId, status: "running" };
    fixture.runs.push(run);
    const claim = () => confirmPublication("local:chat", "figcraft", messageId);
    if (fixture.runs.length === 2) {
      fixture.stopped = true;
      expect((await claim()).status).toBe("unavailable");
      fixture.stopped = false;
      fixture.auth.profileId = "other";
      expect((await claim()).status).toBe("unavailable");
      fixture.auth.profileId = "one";
      run.status = "cancelled";
      expect((await claim()).status).toBe("unavailable");
    } else {
      expect(await claim()).toMatchObject({
        status: "ok",
        message: expect.stringContaining("https://github.com/acme/focus/tree/" + approved.revision),
      });
      run.status = "completed";
    }
    return { _tag: "Success" };
  });
  expect(await submitPublication(publication, button)).toBeUndefined();
  expect(fixture.source).not.toHaveBeenCalled();
  expect(await submitPublication(publication, button)).toEqual(approved);
  expect(fixture.source).toHaveBeenCalledExactlyOnceWith(publication);
});

it.each([true, false])(
  "uses the saved model for a new Publish chat (already connected: %s)",
  async (connected) => {
    fixture.selection.current = "";
    fixture.visible = false;
    fixture.connected = connected;
    fixture.start.mockReset().mockImplementationOnce(async (_, __, { input }) => {
      expect(input.threadId).toBe("fresh");
      expect(input.modelSelection).toEqual(fixture.saved);
      fixture.runs.push({ userMessageId: input.message.messageId, status: "completed" });
      return { _tag: "Success" };
    });
    fixture.create.mockReset().mockResolvedValueOnce({ environmentId: "local", threadId: "fresh" });
    fixture.source.mockReset().mockImplementationOnce(() => {
      expect(fixture.visible).toBe(true);
      return { workspace: "/saved" };
    });
    const prepared = publicationTurn(
      "figcraft",
      undefined,
      { isConnected: true } as HTMLElement,
      "Publish mod",
      () => "Prepare only",
      undefined,
      "selected",
      {} as import("@tanstack/react-router").AnyRouter,
    );
    if (!connected) {
      expect(fixture.create).not.toHaveBeenCalled();
      expect(fixture.source).not.toHaveBeenCalled();
      completeConnectAi("chatgpt", null, readConnectAi(), ProviderInstanceId.make("connected"));
    }
    await prepared;
    expect(fixture.create).toHaveBeenCalledExactlyOnceWith(
      "Publish mod",
      null,
      expect.objectContaining({ modelSelection: fixture.saved }),
    );
    expect(fixture.source).toHaveBeenCalledExactlyOnceWith({
      action: "editorPrepare",
      id: "figcraft",
    });
    expect(fixture.remember).toHaveBeenLastCalledWith(
      "/saved",
      expect.any(String),
      "figcraft",
      undefined,
      "fresh",
      true,
      "selected",
    );
    expect(fixture.start).toHaveBeenCalledOnce();
  },
);

it("lets one approved click reach the sink once, for its own app, chat and message only", async () => {
  fixture.selection.current = "local:chat";
  fixture.visible = true;
  fixture.connected = true;
  fixture.stopped = false;
  fixture.auth.profileId = "one";
  const button = { isConnected: true } as HTMLElement;
  const approved = { id: "one", status: "approved", repo: "acme/focus", revision: "a".repeat(40) };
  const publication = {
    id: "figcraft",
    action: "modPublish" as const,
    workspace: "/fixture",
    reviewedDigest: "selected",
    account: "b".repeat(64),
    repo: approved.repo,
    receiptId: approved.id,
  };
  const outcomes: Record<string, unknown> = {};
  fixture.source.mockReset().mockResolvedValue({ receipt: approved });

  // Approve: wrong app (similar name), wrong chat, a guessed message and a replay never reach
  // the sink; the matching claim does, exactly once with the reviewed payload.
  fixture.start.mockReset().mockImplementationOnce(async (_, __, { input }) => {
    const id = input.message.messageId;
    fixture.runs.push({ userMessageId: id, status: "running" });
    outcomes.wrongApp = (await confirmPublication("local:chat", "figcraft-2", id)).status;
    outcomes.wrongChat = (await confirmPublication("local:other", "figcraft", id)).status;
    outcomes.guessed = (await confirmPublication("local:chat", "figcraft", id + "-x")).status;
    outcomes.beforeApproval = fixture.source.mock.calls.length;
    outcomes.approved = (await confirmPublication("local:chat", "figcraft", id)).status;
    outcomes.replay = (await confirmPublication("local:chat", "figcraft", id)).status;
    fixture.runs.at(-1)!.status = "completed";
    return { _tag: "Success" };
  });
  expect(await submitPublication(publication, button)).toEqual(approved);
  expect(outcomes).toEqual({
    wrongApp: "unavailable",
    wrongChat: "unavailable",
    guessed: "unavailable",
    beforeApproval: 0,
    approved: "ok",
    replay: "unavailable",
  });
  expect(fixture.source).toHaveBeenCalledExactlyOnceWith(publication);

  // Reject: the chat run ends without a claim, so nothing is sent and that click cannot be
  // claimed later; a fresh click after the denial needs its own message and sends once.
  fixture.source.mockClear();
  let stale = "";
  fixture.start.mockReset().mockImplementationOnce(async (_, __, { input }) => {
    stale = input.message.messageId;
    fixture.runs.push({ userMessageId: stale, status: "cancelled" });
    return { _tag: "Success" };
  });
  expect(await submitPublication(publication, button)).toBeUndefined();
  expect(fixture.source).not.toHaveBeenCalled();
  expect((await confirmPublication("local:chat", "figcraft", stale)).status).toBe("unavailable");
  fixture.start.mockReset().mockImplementationOnce(async (_, __, { input }) => {
    expect(input.message.messageId).not.toBe(stale);
    fixture.runs.push({ userMessageId: input.message.messageId, status: "running" });
    expect((await confirmPublication("local:chat", "figcraft", stale)).status).toBe("unavailable");
    expect(
      (await confirmPublication("local:chat", "figcraft", input.message.messageId)).status,
    ).toBe("ok");
    fixture.runs.at(-1)!.status = "completed";
    return { _tag: "Success" };
  });
  expect(await submitPublication(publication, button)).toEqual(approved);
  expect(fixture.source).toHaveBeenCalledTimes(1);

  // A sink that fails: the click is spent (no silent resend) and the person gets a failure.
  fixture.source.mockReset().mockRejectedValue(new Error("sink down"));
  let claim: Promise<unknown> | undefined;
  fixture.start.mockReset().mockImplementationOnce(async (_, __, { input }) => {
    fixture.runs.push({ userMessageId: input.message.messageId, status: "running" });
    claim = confirmPublication("local:chat", "figcraft", input.message.messageId);
    await claim.catch(() => undefined);
    outcomes.afterFailure = (
      await confirmPublication("local:chat", "figcraft", input.message.messageId)
    ).status;
    fixture.runs.at(-1)!.status = "failed";
    return { _tag: "Success" };
  });
  await expect(submitPublication(publication, button)).rejects.toThrow();
  await expect(claim).rejects.toThrow("sink down");
  expect(outcomes.afterFailure).toBe("unavailable");
  expect(fixture.source).toHaveBeenCalledTimes(1);
});

it("sends a confirmed publish event only after the Store accepted it, never for click, approval, cancel, failure or a private review", async () => {
  fixture.selection.current = "local:chat";
  fixture.visible = true;
  fixture.connected = true;
  fixture.stopped = false;
  fixture.auth.profileId = "one";
  const button = { isConnected: true } as HTMLElement;
  const sent: TelemetryTrackInput[] = [];
  configureDesktopAnalytics({
    send: (_env, input) => void sent.push(input),
    getPrimaryEnvironmentId: () => EnvironmentId.make("env-publish-completed"),
  });
  const approved = { id: "one", status: "approved", repo: "acme/focus", revision: "a".repeat(40) };
  const mod = {
    id: "figcraft",
    action: "modPublish" as const,
    workspace: "/fixture",
    reviewedDigest: "selected",
    account: "b".repeat(64),
    repo: approved.repo,
    receiptId: approved.id,
  };
  const app = {
    id: "notes",
    action: "communityPublish" as const,
    reviewedDigest: "selected",
    account: "b".repeat(64),
    repo: "acme/notes",
    receiptId: "one",
  };
  // `claims` approvals are replayed; `run` decides how the chat run ends.
  const attempt = async (
    request: typeof mod | typeof app | (Omit<typeof mod, "action"> & { action: "modSubmit" }),
    sink: unknown,
    end: "completed" | "cancelled",
    claims: number,
  ) => {
    sent.length = 0;
    fixture.source.mockReset();
    if (sink instanceof Error) fixture.source.mockRejectedValue(sink);
    else fixture.source.mockResolvedValue(sink);
    const chat = request.action === "communityPublish" ? "local:" + request.id : request.id;
    fixture.selection.current = "local:chat";
    fixture.editor = chat;
    fixture.start.mockReset().mockImplementationOnce(async (_, __, { input }) => {
      const id = input.message.messageId;
      fixture.runs.push({ userMessageId: id, status: "running" });
      expect(sent).toEqual([]); // the click and the chat turn alone send nothing
      for (let i = 0; i < claims; i++)
        await confirmPublication("local:chat", chat, id).catch(() => undefined);
      fixture.runs.at(-1)!.status = end;
      return { _tag: "Success" };
    });
    await submitPublication(request, button).catch(() => undefined);
    return sent.map((entry) => entry);
  };

  // Confirmed: one event per kind, replayed approval still one, and nothing else rides along.
  expect(await attempt(mod, { receipt: approved }, "completed", 2)).toEqual([
    { event: "desktop.publish_mod.completed" },
  ]);
  expect(
    await attempt(app, { submission: { repo: "acme/notes", status: "approved" } }, "completed", 2),
  ).toEqual([{ event: "desktop.publish_app.completed" }]);
  expect(
    await attempt(app, { submission: { repo: "acme/notes", status: "pending" } }, "completed", 2),
  ).toEqual([{ event: "desktop.publish_app.completed" }]);

  // Not confirmed: cancelled before approval, a failed sink, and receipts that do not prove it.
  expect(await attempt(mod, { receipt: approved }, "cancelled", 0)).toEqual([]);
  expect(await attempt(mod, new Error("sink down"), "completed", 1)).toEqual([]);
  expect(
    await attempt(mod, { receipt: { ...approved, revision: undefined } }, "completed", 1),
  ).toEqual([]);
  expect(
    await attempt(mod, { receipt: { ...approved, repo: "acme/other" } }, "completed", 1),
  ).toEqual([]);
  expect(
    await attempt(app, { submission: { repo: "acme/other", status: "pending" } }, "completed", 1),
  ).toEqual([]);
  expect(await attempt(app, new Error("sink down"), "completed", 1)).toEqual([]);

  // Private review is a separate step and never counts as a publication.
  expect(
    await attempt(
      { ...mod, action: "modSubmit" },
      { receipt: { id: "one", status: "approved" } },
      "completed",
      1,
    ),
  ).toEqual([]);
  expect(
    await attempt(
      { ...app, action: "communityDraft" as never, receiptId: undefined as never },
      { receipt: { id: "one", status: "pending" } },
      "completed",
      1,
    ),
  ).toEqual([]);
  fixture.editor = "figcraft";
  setDesktopEventTransportForTest(null);
});
