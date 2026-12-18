import { ProviderInstanceId } from "@t3tools/contracts";
import { expect, it, vi } from "vite-plus/test";
import { closeConnectAi, completeConnectAi, readConnectAi } from "~/lib/connectAi";
import { confirmModPublication, submitMod } from "./modPublication";
import { publicationTurn } from "./publicationChat";

const fixture = vi.hoisted(() => ({
  start: vi.fn(),
  source: vi.fn(),
  remember: vi.fn(),
  connected: false,
  visible: false,
  auth: { profileId: "one" },
  runs: [] as { userMessageId: string; status: string }[],
  selection: { current: "local:chat" },
  model: { instanceId: "connected", model: "current" },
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
    modelSelection: fixture.model,
    runtimeMode: "approval-required",
    interactionMode: "default",
  }),
}));
vi.mock("~/state/primaryEnvironment", () => ({ localEnvironmentIdAtom: "localId" }));
vi.mock("~/state/server", () => ({ environmentServerConfigsAtom: "config" }));
vi.mock("~/state/threads", () => ({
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
                  { providers: [{ instanceId: "connected", models: [{ slug: "current" }] }] },
                ],
              ]),
  },
}));
vi.mock("@t3tools/client-runtime/state/runtime", () => ({ runAtomCommand: fixture.start }));
vi.mock("./sourceAgent", () => ({
  choices: () => [{ selection: fixture.model, auth: fixture.auth }],
  startBoundSourceTurn: async (
    host: { start: (input: unknown) => Promise<unknown> },
    target: { ref: { threadId: string } },
    _title: string,
    text: string,
    context: unknown,
    messageId: string,
  ) =>
    host.start({
      input: {
        ...target,
        threadId: target.ref.threadId,
        message: { messageId, text, context, attachments: [] },
      },
    }),
}));
vi.mock("./sourceClient", () => ({ source: fixture.source }));
vi.mock("./sourceTurn", () => ({ rememberSourceDraft: fixture.remember }));
vi.mock("./library", () => ({
  activeEditor: () => "figcraft",
  revealEditorChat: () => {
    fixture.visible = true;
  },
  visibleChatEditor: () => (fixture.visible ? "figcraft" : null),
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
  completeConnectAi("chatgpt", model, request);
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
        message: expect.objectContaining({ attachments: [] }),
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
    const { messageId, context } = input.message;
    expect(context.records[0].payload.instructions).toContain(messageId);
    const run = { userMessageId: messageId, status: "running" };
    fixture.runs.push(run);
    const claim = () => confirmModPublication("local:chat", "figcraft", messageId);
    if (fixture.runs.length === 2) {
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
  expect(await submitMod(publication, button)).toBeUndefined();
  expect(fixture.source).not.toHaveBeenCalled();
  expect(await submitMod(publication, button)).toEqual(approved);
  expect(fixture.source).toHaveBeenCalledExactlyOnceWith(publication);
});
