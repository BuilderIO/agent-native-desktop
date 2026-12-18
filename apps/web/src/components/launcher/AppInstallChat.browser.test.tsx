import "~/index.css";
import { GTProvider } from "gt-react";
import { expect, it, vi } from "vite-plus/test";
import { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { Atom } from "effect/reactivity";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { environmentThreadDetails, environmentThreadShells } from "~/state/threads";
import { environmentServerConfigsAtom } from "~/state/server";
import { primaryEnvironmentIdAtom } from "~/state/primaryEnvironment";
import { threadSelection } from "~/launcherThreadTabs";
import { closeConnectAi, completeConnectAi, readConnectAi } from "~/lib/connectAi";
import { ProviderInstanceId } from "@t3tools/contracts";
import { setExploringWithoutAI, exploringWithoutAI } from "~/lib/appLauncher";
import { InstallStatus } from "./InstallStatus";
import { useComposerDraftStore } from "~/composerDraftStore";
import { acquireFromChat, startAppInstall } from "./installChat";
import { render } from "../../../test/render";
import { TooltipProvider } from "../ui/tooltip";
import { AppGet } from "./AppGet";
import { editors, activeEditor, setEditor, useLibrary, clearError, acquireForMod } from "./library";

const { source, createThread, sendTurn, openModChat } = vi.hoisted(() => ({
  source: vi.fn(),
  createThread: vi.fn(),
  sendTurn: vi.fn(),
  openModChat: vi.fn(),
}));
vi.mock("./sourceClient", () => ({
  source,
  hasT3: true,
  hasSource: true,
  subscribeToT3Update: vi.fn(),
}));
vi.mock("./modJobGateway", () => ({
  modJobGateway: { createThread, sendTurn },
  resumeModJobs: vi.fn(),
}));
vi.mock("./modAppChat", () => ({ openModChat }));

const local = EnvironmentId.make("local");
const model = { instanceId: ProviderInstanceId.make("codex"), model: "test" };
let connected = true;
let provider = model;
let active = 0;
const controls = new Map<string, ReturnType<typeof makeTurn>>();
function makeTurn() {
  return Atom.make({
    projection: { runs: [] as { id?: string; userMessageId: string; status: string }[] },
  });
}
const nextThread = () => ({ environmentId: local, threadId: ThreadId.make("install-" + ++active) });
function end(threadId: string, status = "completed") {
  const turn = sendTurn.mock.calls.findLast(([ref]) => ref.threadId === threadId)!;
  if (!controls.has(threadId)) controls.set(threadId, makeTurn());
  appAtomRegistry.set(controls.get(threadId)!, {
    projection: { runs: [{ userMessageId: turn[3].messageId, status }] },
  });
}
function setupAgent() {
  connected = true;
  provider = model;
  vi.clearAllMocks();
  controls.clear();
  const read = appAtomRegistry.get.bind(appAtomRegistry);
  vi.spyOn(appAtomRegistry, "get").mockImplementation((atom) => {
    if (atom === primaryEnvironmentIdAtom) return local;
    if (atom === environmentServerConfigsAtom)
      return new Map([
        [
          local,
          {
            settings: {
              defaultModelSelection: provider,
              providerInstances: {
                [provider.instanceId]: {
                  driver: provider === model ? "codex" : "pi",
                  enabled: true,
                  config: {},
                },
              },
              projectSettingsOverrides: {},
            },
            providers: connected
              ? [
                  {
                    instanceId: provider.instanceId,
                    driver: provider === model ? "codex" : "pi",
                    displayName: "Codex",
                    enabled: true,
                    installed: true,
                    status: "ready",
                    auth: { status: "authenticated" },
                    models: [
                      {
                        slug: "catalog-first",
                        name: "Catalog first",
                        isCustom: false,
                        isDefault: true,
                      },
                      { slug: provider.model, name: "Test", isCustom: false },
                    ],
                    slashCommands: [],
                    skills: [],
                  },
                ]
              : [],
          },
        ],
      ]);
    return read(atom);
  });
  vi.spyOn(environmentThreadDetails, "quietThreadAtom").mockImplementation((ref) => {
    if (!controls.has(ref.threadId)) controls.set(ref.threadId, makeTurn());
    return controls.get(ref.threadId)! as never;
  });
  createThread.mockImplementation(async () => nextThread());
  openModChat.mockImplementation(async (_router, ref) => {
    threadSelection.current = ref.environmentId + ":" + ref.threadId;
  });
  sendTurn.mockImplementation(async () => {});
  return {
    [Symbol.dispose]() {
      threadSelection.current = null;
      closeConnectAi();
      vi.restoreAllMocks();
    },
  };
}

function View({ id }: { id: string }) {
  const { busy, error } = useLibrary();
  return (
    <GTProvider translations={{ en: {} }} locale="en">
      <TooltipProvider>
        <AppGet
          app={editors.find((a) => a.id === id)!}
          actionLabel="Get"
          installed={false}
          busyAppId={busy}
        />
        <output>{error}</output>
      </TooltipProvider>
    </GTProvider>
  );
}

it.each([
  ["opendaw", "openDAW"],
  ["excalidraw", "Excalidraw"],
])("requires the exact tool call before stock checks and local builds for %s", async (id, name) => {
  using _agent = setupAgent();
  vi.clearAllMocks();
  const thread = nextThread();
  createThread.mockResolvedValue(thread);
  source.mockImplementation(async ({ action }) => {
    if (action === "editorStock") throw new Error("fetch failed at /Users/private");
    return { setupIssue: "failed", setupError: "Rust nightly missing in /Users/private" };
  });
  await using screen = await render(<View id={id} />);
  await screen.getByRole("button", { name: "Get " + name }).click();
  await vi.waitFor(() => expect(sendTurn).toHaveBeenCalledOnce());
  expect(createThread).toHaveBeenCalledExactlyOnceWith(
    "Install " + name,
    null,
    expect.objectContaining({ environmentId: local, modelSelection: model }),
  );
  expect(openModChat).toHaveBeenCalledExactlyOnceWith(screen.router, thread);
  expect(openModChat.mock.invocationCallOrder[0]).toBeLessThan(
    sendTurn.mock.invocationCallOrder[0]!,
  );
  expect(sendTurn.mock.calls[0]![2].records[0].payload.instructions).toContain(
    "agent_native_app_get " + JSON.stringify({ app: id, action: "get" }),
  );
  expect(JSON.stringify(sendTurn.mock.calls)).not.toContain("/Users/");
  expect(source).not.toHaveBeenCalled();
  expect(await acquireFromChat(thread, id, "get", () => true)).toMatchObject({
    status: "failed",
  });
  end(thread.threadId);
  await expect.element(screen.getByRole("button", { name: "Get " + name })).toBeEnabled();
  expect(sendTurn).toHaveBeenCalledOnce();
  expect(screen.container.querySelector("output")!.textContent).toBe("");
});

it("keeps diagnostics out of the Store if a provider cannot start", async () => {
  using _agent = setupAgent();
  vi.clearAllMocks();
  createThread.mockResolvedValue(null);
  source.mockResolvedValue({ setupIssue: "failed", setupError: "rustup at /Users/private" });
  await using screen = await render(<View id="opendaw" />);
  try {
    await screen.getByRole("button", { name: "Get openDAW" }).click();
    await vi.waitFor(() => expect(createThread).toHaveBeenCalledOnce());
    await expect.element(screen.getByRole("button", { name: "Get openDAW" })).toBeEnabled();
    expect(source).not.toHaveBeenCalled();
    expect(screen.container.textContent).not.toMatch(/rustup|private/);
    expect(sendTurn).not.toHaveBeenCalled();
    expect(createThread).toHaveBeenCalledOnce();
  } finally {
    clearError();
  }
});

it("keeps other Get buttons enabled during a download and cancels only its own approval", async () => {
  using _agent = setupAgent();
  vi.clearAllMocks();
  const first = Promise.withResolvers<{ setupIssue: string }>();
  const second = Promise.withResolvers<{ setupIssue: string }>();
  source.mockImplementation(async ({ action, id }) => {
    if (action === "editorStock") return {};
    if (action === "cancelApproval" && id === "excalidraw")
      first.resolve({ setupIssue: "cancelled" });
    return id === "excalidraw" ? first.promise : second.promise;
  });
  sendTurn.mockImplementation(async (ref, _text, context) => {
    const id = context.records[0].payload.installAppId;
    await acquireFromChat(ref, id, "get", () => true);
    queueMicrotask(() => end(ref.threadId));
  });
  const { setGetStage } = await import("./getProgress");
  await using screen = await render(
    <>
      <View id="excalidraw" />
      <View id="posthog" />
    </>,
  );
  try {
    const a = screen.getByRole("button", { name: "Get Excalidraw" });
    const b = screen.getByRole("button", { name: "Get PostHog" });
    await a.click();
    await vi.waitFor(() =>
      expect(source).toHaveBeenCalledWith(
        expect.objectContaining({ action: "editorInstall", id: "excalidraw" }),
      ),
    );
    setGetStage("excalidraw", "approval");

    expect(b.element()).toBeEnabled();
    await b.click();
    await expect.element(screen.getByRole("progressbar", { name: /PostHog/ })).toBeVisible();
    await screen.getByRole("button", { name: "Cancel Excalidraw" }).click();
    await expect.element(a).toBeEnabled();
    await expect.element(screen.getByRole("progressbar", { name: /PostHog/ })).toBeVisible();
  } finally {
    first.resolve({ setupIssue: "cancelled" });
    second.resolve({ setupIssue: "cancelled" });
  }
  await expect.element(screen.getByRole("button", { name: "Get PostHog" })).toBeEnabled();
  expect(sendTurn).toHaveBeenCalledTimes(2);
});

it("finishes only the requested Get from its own chat after switching, preserving the draft", async () => {
  using _agent = setupAgent();
  vi.clearAllMocks();
  const thread = { environmentId: EnvironmentId.make("local"), threadId: ThreadId.make("setup") };
  const other = { ...thread, threadId: ThreadId.make("writing") };
  const drafts = useComposerDraftStore.getState();
  const background = (
    ref: typeof thread,
    app = "opendaw",
    action: "get" | "open" | "pin_to_dock" = "get",
  ) => acquireFromChat(ref, app, action, () => false);
  createThread.mockResolvedValue(thread);
  source.mockResolvedValue({ saved: true });
  await using screen = await render(<View id="opendaw" />);
  await screen.getByRole("button", { name: "Get openDAW" }).click();
  await vi.waitFor(() => expect(sendTurn).toHaveBeenCalledOnce());
  setEditor("figcraft", true);
  drafts.setPrompt(other, "Keep this draft");
  try {
    await expect.element(screen.getByRole("progressbar")).toBeVisible();
    for (const result of await Promise.all([
      background(other),
      background({ ...thread, environmentId: EnvironmentId.make("remote") }),
      background(thread, "pireel"),
      background(thread, "opendaw", "open"),
      background(thread, "opendaw", "pin_to_dock"),
    ]))
      expect(result.status).toBe("unavailable");
    expect(source).not.toHaveBeenCalled();
    const prerequisite = acquireForMod(
      editors.find((a) => a.id === "opendaw")!,
      new AbortController().signal,
    );
    expect(await background(thread)).toMatchObject({ status: "superseded" });
    end(thread.threadId);
    expect(await prerequisite).toBe(true);
    expect(await background(thread)).toMatchObject({ status: "unavailable" });
    expect(source).toHaveBeenCalledExactlyOnceWith({
      action: "editorInstall",
      id: "opendaw",
      requestId: expect.any(String),
      authorized: true,
    });
    expect(
      JSON.parse(localStorage.getItem("agent-native:launcher-library:v1")!).installed.opendaw,
    ).toBeDefined();
    expect(activeEditor()).toBe("figcraft");
    expect(drafts.getComposerDraft(other)?.prompt).toBe("Keep this draft");
    expect(openModChat).toHaveBeenCalledOnce();
  } finally {
    drafts.setPrompt(other, "");
    setEditor(null);
  }
});

it("releases a stopped install chat without authorizing a later background Get", async () => {
  using _agent = setupAgent();
  vi.clearAllMocks();
  const thread = { environmentId: EnvironmentId.make("local"), threadId: ThreadId.make("stopped") };
  createThread.mockResolvedValue(thread);
  await using screen = await render(<View id="pireel" />);
  const get = screen.getByRole("button", { name: "Get Pireel" });
  await get.click();
  await vi.waitFor(() => expect(sendTurn).toHaveBeenCalledOnce());
  end(thread.threadId, "interrupted");
  await expect.element(get).toBeEnabled();
  expect(await acquireFromChat(thread, "pireel", "get", () => false)).toMatchObject({
    status: "unavailable",
  });
  expect(source).not.toHaveBeenCalled();
});

it("cancels skipped setup permanently and reconnects a failed turn without losing notes", async () => {
  using _agent = setupAgent();
  const thread = nextThread();
  createThread.mockResolvedValue(thread);
  connected = false;
  await using screen = await render(<View id="pireel" />);
  const get = screen.getByRole("button", { name: "Get Pireel" });
  await get.click();
  await vi.waitFor(() => expect(readConnectAi()).toBeTruthy());
  closeConnectAi();
  await expect.element(get).toBeEnabled();
  connected = true;
  completeConnectAi("chatgpt", model);
  expect(source).not.toHaveBeenCalled();
  expect(createThread).not.toHaveBeenCalled();
  await get.click();
  await vi.waitFor(() => expect(sendTurn).toHaveBeenCalledOnce());
  const drafts = useComposerDraftStore.getState();
  drafts.setPrompt(thread, "Keep my notes");
  await screen.rerender(
    <GTProvider translations={{ en: {} }} locale="en">
      <TooltipProvider>
        <InstallStatus thread={thread} />
      </TooltipProvider>
    </GTProvider>,
  );
  await expect.element(screen.getByText("Installing Pireel")).toBeVisible();
  end(thread.threadId, "failed");
  await screen.getByRole("button", { name: "Connect AI" }).click();
  await vi.waitFor(() => expect(readConnectAi()).toBeTruthy());
  completeConnectAi("chatgpt", model);
  await vi.waitFor(() => expect(sendTurn).toHaveBeenCalledTimes(2));
  expect(createThread).toHaveBeenCalledOnce();
  expect(source).not.toHaveBeenCalled();
  source.mockResolvedValue({ saved: true });
  await acquireFromChat(thread, "pireel", "get", () => false);
  end(thread.threadId);
  await expect.element(screen.getByRole("button", { name: "Use app" })).toBeVisible();
  expect(source).toHaveBeenCalledOnce();
  expect(drafts.getComposerDraft(thread)?.prompt).toBe("Keep my notes");
  drafts.setPrompt(thread, "");
});

it("aborts an already claimed tool when Stop targets that run, without handing it off again", async () => {
  using _agent = setupAgent();
  const thread = nextThread();
  const shell = Atom.make({
    source: { latestRunStopRequested: false },
    latestRun: { runId: "owned" },
  });
  vi.spyOn(environmentThreadShells, "quietThreadShellAtom").mockReturnValue(shell as never);
  createThread.mockResolvedValueOnce(thread);
  const cancel = vi.fn();
  const handle = startAppInstall("opendaw", () => true, { cancel });
  const pending = Promise.withResolvers<{ status: "declined"; detail: string }>();
  const resume = vi.fn(() => pending.promise);
  const done = handle.run(resume);
  await vi.waitFor(() => expect(sendTurn).toHaveBeenCalledOnce());
  const messageId = sendTurn.mock.calls[0]![3].messageId;
  appAtomRegistry.set(controls.get(thread.threadId)!, {
    projection: { runs: [{ id: "owned", userMessageId: messageId, status: "running" }] },
  });
  const tool = acquireFromChat(thread, "opendaw", "get", () => false);
  expect(resume).toHaveBeenCalledOnce();
  appAtomRegistry.set(shell, {
    source: { latestRunStopRequested: true },
    latestRun: { runId: "other" },
  });
  expect(handle.signal.aborted).toBe(false);
  appAtomRegistry.set(shell, {
    source: { latestRunStopRequested: true },
    latestRun: { runId: "owned" },
  });
  expect(await done).toBe(false);
  expect(handle.signal.aborted).toBe(true);
  expect(cancel).toHaveBeenCalledOnce();
  expect(await acquireFromChat(thread, "opendaw", "get", () => true)).toMatchObject({
    status: "unavailable",
  });
  expect(await tool).toMatchObject({ status: "declined" });
  pending.resolve({ status: "declined", detail: "opendaw" });
});

it("uses a connected Pi provider after Browse the Store without another sign-in", async () => {
  using _agent = setupAgent();
  provider = { instanceId: ProviderInstanceId.make("pi"), model: "test/qwen" };
  const thread = nextThread();
  createThread.mockResolvedValueOnce(thread);
  const previous = exploringWithoutAI();
  setExploringWithoutAI(true);
  try {
    const handle = startAppInstall("opendaw", () => true);
    const result = handle.run();
    await vi.waitFor(() => expect(sendTurn).toHaveBeenCalledOnce());
    expect(readConnectAi()).toBeNull();
    expect(createThread.mock.calls[0]![2].modelSelection).toEqual(provider);
    expect(sendTurn.mock.calls[0]![3].modelSelection).toEqual(provider);
    expect(exploringWithoutAI()).toBe(false);
    expect(source).not.toHaveBeenCalled();
    end(thread.threadId, "interrupted");
    expect(await result).toBe(false);
  } finally {
    setExploringWithoutAI(previous);
  }
});
