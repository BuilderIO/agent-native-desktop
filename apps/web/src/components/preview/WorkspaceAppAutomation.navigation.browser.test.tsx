import { appAtomRegistry, AppAtomRegistryProvider } from "~/rpc/atomRegistry";
import { environmentThreadDetails, environmentThreadShells } from "~/state/threads";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as Atom from "effect/reactivity/Atom";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { expect, it, vi } from "vite-plus/test";
import { render, stubGlobal } from "../../../test/render";
import { WorkspaceAppAutomation } from "./WorkspaceAppAutomation";

const host = await vi.hoisted(async () => {
  const { Atom } = await import("effect/reactivity");
  return {
    requests: undefined as unknown,
    scene: Symbol(),
    configs: Atom.keepAlive(
      Atom.make(
        new Map([
          [
            "local",
            {
              providers: [
                { instanceId: "codex-1", driver: "codex" },
                { instanceId: "other-1", driver: "opencode" },
              ],
            },
          ],
        ]),
      ),
    ),
    /** Records only the calls that found their chat on screen, the gate the real actions apply. */
    acted: vi.fn(),
  };
});
const commands = vi.hoisted(() => vi.fn(async () => ({ _tag: "Success", value: undefined })));
vi.mock("@t3tools/client-runtime/state/runtime", async (original) => ({
  ...(await original<typeof import("@t3tools/client-runtime/state/runtime")>()),
  runAtomCommand: commands,
}));
vi.mock("~/state/preview", () => ({
  previewEnvironment: {
    workspaceAppRequests: () => host.requests,
    workspaceAppRespond: "respond",
  },
}));
vi.mock("~/state/server", async (original) => ({
  ...(await original<typeof import("~/state/server")>()),
  get environmentServerConfigsAtom() {
    return host.configs;
  },
}));
vi.mock("../chat/composerApps", async (original) => ({
  ...(await original<typeof import("../chat/composerApps")>()),
  acquireAppForMessage: async (
    thread: { threadId: string },
    input: { app: string },
    visible: () => boolean,
  ) => {
    if (!visible()) return { status: "unavailable" };
    host.acted(thread.threadId, input.app);
    return { status: "installed" };
  },
}));
// The real setup refuses to start unless its chat is on screen, which this stands in for.
vi.mock("../launcher/prepareAttachedSource", async (original) => ({
  ...(await original<typeof import("../launcher/prepareAttachedSource")>()),
  prepareAttachedSource: async (
    ref: { threadId: string },
    input: { appId: string },
    visible: () => boolean,
  ) => {
    if (!visible()) return { reason: "stale" };
    host.acted(ref.threadId, "prepare:" + input.appId);
    return { workspace: "/managed/" + input.appId };
  },
}));
vi.mock("../launcher/editorBridge", async (original) => ({
  ...(await original<typeof import("../launcher/editorBridge")>()),
  editorScene: () => host.scene,
  updateVisibleScene: async (input: { operation: string }, visible: () => boolean) => {
    if (!visible()) return { applied: false, reason: "not-visible" };
    host.acted("origin", input.operation);
    return { applied: true };
  },
}));

const environmentId = EnvironmentId.make("local");
const acquire = {
  operation: "acquireApp",
  action: "get",
  app: "plannotator",
  installRunId: "run",
};
const prepareSource = {
  operation: "prepareSource",
  appId: "deckcraft",
  projectId: "project",
  runId: "run",
  messageId: "m",
};
const canvasEdit = {
  operation: "updateElements",
  elements: [{ id: "title", text: "Hello" }],
  confirm: false,
};

type Shell = {
  latestUserMessageAt: string;
  runtime: { activeRunId: string | null; providerInstanceId: string };
  source: { latestRunStopRequested?: boolean };
};

/** A chat mid-turn that the person is looking at, with a way to move away and back. */
async function chatMidTurn(provider = "codex-1") {
  commands.mockClear();
  host.acted.mockClear();
  const shell = Atom.keepAlive(
    Atom.make<Shell>({
      latestUserMessageAt: "2026-01-01T00:00:00.000Z",
      runtime: { activeRunId: "run", providerInstanceId: provider },
      source: {},
    }),
  );
  const noShell = Atom.keepAlive(Atom.make(null));
  const shells = vi
    .spyOn(environmentThreadShells, "threadShellAtom")
    .mockImplementation((ref) => (ref.threadId === "origin" ? shell : noShell) as never);
  const detail = Atom.keepAlive(
    Atom.make({
      projection: {
        runs: [{ id: "run", status: "running", userMessageId: "m" }],
        messages: [{ id: "m", runId: "run", role: "user", text: "Get Plannotator" }],
      },
    }),
  );
  const details = vi
    .spyOn(environmentThreadDetails, "quietThreadAtom")
    .mockReturnValue(detail as never);
  const requests = Atom.make(
    AsyncResult.success<unknown>({ type: "connected", connectionId: "connection" }),
  );
  host.requests = requests;
  const bridge = stubGlobal("desktopBridge", { getClientPlatform: () => "darwin" });
  const view = (visibleThreadId: string) => (
    <AppAtomRegistryProvider>
      <WorkspaceAppAutomation environmentId={environmentId} visibleThreadId={visibleThreadId} />
    </AppAtomRegistryProvider>
  );
  const screen = await render(view("origin"));
  const answers = () =>
    (commands.mock.calls as unknown as [unknown, unknown, { input?: Record<string, unknown> }][])
      .map((call) => call[2]?.input)
      .filter((input) => input?.requestId !== undefined);
  return {
    open: (thread: string) => screen.rerender(view(thread)),
    ask: (input: object, { threadId = "origin", timeoutMs = 3_600_000 } = {}) =>
      appAtomRegistry.set(
        requests,
        AsyncResult.success<unknown>({
          type: "request",
          connectionId: "connection",
          request: { requestId: "request", threadId, input, timeoutMs },
        }),
      ),
    reconnect: () =>
      appAtomRegistry.set(
        requests,
        AsyncResult.success<unknown>({ type: "connected", connectionId: "replacement" }),
      ),
    change: (next: (current: Shell) => Shell) =>
      appAtomRegistry.set(shell, next(appAtomRegistry.get(shell))),
    answers,
    answer: () =>
      vi.waitFor(() => {
        const [first] = answers();
        if (!first) throw new Error("No answer yet");
        return first;
      }),
    async [Symbol.asyncDispose]() {
      await screen[Symbol.asyncDispose]();
      bridge[Symbol.dispose]();
      shells.mockRestore();
      details.mockRestore();
    },
  };
}

it.each([
  { input: acquire, result: { status: "installed" }, acted: "plannotator" },
  { input: canvasEdit, result: { applied: true }, acted: "updateElements" },
  {
    input: prepareSource,
    result: { workspace: "/managed/deckcraft" },
    acted: "prepare:deckcraft",
  },
])(
  "waits for the person to return before $input.operation acts, then acts once",
  async ({ input, result, acted }) => {
    await using chat = await chatMidTurn();
    await chat.open("another-chat");
    chat.ask(input);
    await chat.open("third-chat");
    expect(chat.answers()).toEqual([]);
    expect(host.acted).not.toHaveBeenCalled();

    await chat.open("origin");
    expect(await chat.answer()).toMatchObject({ ok: true, result });
    expect(host.acted.mock.calls).toEqual([["origin", acted]]);
  },
);

it.each([
  [
    "the run ended",
    (shell: Shell) => ({ ...shell, runtime: { ...shell.runtime, activeRunId: null } }),
  ],
  [
    "the person stopped the run",
    (shell: Shell) => ({ ...shell, source: { latestRunStopRequested: true } }),
  ],
  [
    "the person sent another message",
    (shell: Shell) => ({ ...shell, latestUserMessageAt: "2026-01-01T00:01:00.000Z" }),
  ],
])("gives up a waiting install for good once %s", async (_why, change) => {
  await using chat = await chatMidTurn();
  await chat.open("another-chat");
  chat.ask(acquire);
  chat.change(change);
  expect(await chat.answer()).toMatchObject({ result: { status: "unavailable" } });
  await chat.open("origin");
  expect(host.acted).not.toHaveBeenCalled();
  expect(chat.answers()).toHaveLength(1);
});

it("never runs a waiting edit for a connection that was replaced", async () => {
  await using chat = await chatMidTurn();
  await chat.open("another-chat");
  chat.ask(canvasEdit);
  chat.reconnect();
  expect(await chat.answer()).toMatchObject({ result: { applied: false } });
  await chat.open("origin");
  expect(host.acted).not.toHaveBeenCalled();
});

it.each([
  ["a chat that was never on screen", "codex-1", { threadId: "background-chat" }],
  ["a provider that cannot wait that long", "other-1", {}],
  ["a server deadline with no time to wait", "codex-1", { timeoutMs: 65_000 }],
])("refuses %s at once", async (_case, provider, request) => {
  await using chat = await chatMidTurn(provider);
  await chat.open("another-chat");
  chat.ask(canvasEdit, request);
  expect(await chat.answer()).toMatchObject({ result: { applied: false } });
  expect(host.acted).not.toHaveBeenCalled();
});

it("refuses a late edit if the same message is now running again", async () => {
  await using chat = await chatMidTurn();
  await chat.open("another-chat");
  chat.change((shell) => ({ ...shell, runtime: { ...shell.runtime, activeRunId: "retry" } }));
  chat.ask(canvasEdit);
  await chat.open("origin");
  expect(await chat.answer()).toMatchObject({ result: { applied: false } });
  expect(host.acted).not.toHaveBeenCalled();
});

it.each(["before", "after"])(
  "does not apply a waiting edit to a board replaced %s the tool request",
  async (order) => {
    await using chat = await chatMidTurn();
    await chat.open("another-chat");
    if (order === "before") host.scene = Symbol();
    chat.ask(canvasEdit);
    if (order === "after") host.scene = Symbol();
    await chat.open("origin");
    expect(await chat.answer()).toMatchObject({ result: { applied: false } });
    await chat.open("another-chat");
    await chat.open("origin");
    expect(host.acted).not.toHaveBeenCalled();
    expect(chat.answers()).toHaveLength(1);
  },
);

it.each([
  [
    "the run ended",
    (shell: Shell) => ({ ...shell, runtime: { ...shell.runtime, activeRunId: null } }),
  ],
  [
    "the person stopped the run",
    (shell: Shell) => ({ ...shell, source: { latestRunStopRequested: true } }),
  ],
  [
    "the person sent another message",
    (shell: Shell) => ({ ...shell, latestUserMessageAt: "2026-01-01T00:01:00.000Z" }),
  ],
])("never starts a deferred source setup once %s", async (_why, change) => {
  await using chat = await chatMidTurn();
  await chat.open("another-chat");
  chat.ask(prepareSource);
  chat.change(change);
  expect(await chat.answer()).toMatchObject({ result: { reason: "stale" } });
  await chat.open("origin");
  expect(host.acted).not.toHaveBeenCalled();
  expect(chat.answers()).toHaveLength(1);
});

it("never starts a deferred source setup for a connection that was replaced", async () => {
  await using chat = await chatMidTurn();
  await chat.open("another-chat");
  chat.ask(prepareSource);
  chat.reconnect();
  expect(await chat.answer()).toMatchObject({ result: { reason: "stale" } });
  await chat.open("origin");
  expect(host.acted).not.toHaveBeenCalled();
});

it("does not hold a source setup for a chat that was never on screen", async () => {
  await using chat = await chatMidTurn();
  await chat.open("another-chat");
  chat.ask(prepareSource, { threadId: "background-chat" });
  expect(await chat.answer()).toMatchObject({ result: { reason: "stale" } });
  expect(host.acted).not.toHaveBeenCalled();
});

it("starts source setup at once while its chat stays on screen", async () => {
  await using chat = await chatMidTurn();
  chat.ask(prepareSource);
  expect(await chat.answer()).toMatchObject({ result: { workspace: "/managed/deckcraft" } });
  expect(host.acted.mock.calls).toEqual([["origin", "prepare:deckcraft"]]);
});
