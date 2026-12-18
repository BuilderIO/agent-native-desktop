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
import { LauncherHome } from "./LauncherHome";
import { LauncherPaletteCatalog, useLauncherSearch } from "../CommandPaletteLauncher";
import { useComposerDraftStore } from "~/composerDraftStore";
import { acquireFromChat, startAppInstall } from "./installChat";
import { render } from "../../../test/render";
import { TooltipProvider } from "../ui/tooltip";
import { AppGet } from "./AppGet";
import {
  editors,
  acquireById,
  activeEditor,
  closeEditor,
  isAppInstalled,
  removeEditor,
  setEditor,
  useLibrary,
  clearError,
  acquireForMod,
} from "./library";

const ensure = vi.hoisted(() => {
  const ensure = vi.fn();
  vi.stubGlobal("launcherPackages", { ensure });
  return ensure;
});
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
vi.mock("./useSourceChat", () => ({ useSourceChat: () => vi.fn() }));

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
  expect(sendTurn.mock.calls[0]![1]).toMatch(new RegExp("^Install \\[" + name + "\\]\\("));
  expect(sendTurn.mock.calls[0]![2].records[0].payload.instructions).toContain(
    "agent_native_app_get " + JSON.stringify({ app: id, action: "get" }),
  );
  expect(JSON.stringify(sendTurn.mock.calls)).not.toContain("/Users/");
  expect(source).not.toHaveBeenCalled();
  expect(await acquireFromChat(thread, id, "get", () => true)).toMatchObject({
    status: "failed",
  });
  end(thread.threadId);
  await vi.waitFor(() => expect(sendTurn).toHaveBeenCalledTimes(2));
  expect(sendTurn.mock.calls[1]![0]).toEqual(thread);
  expect(sendTurn.mock.calls[1]![2].records[0].payload.instructions).toContain(
    "Do not call it if nothing has changed",
  );
  expect(source).toHaveBeenCalledOnce();
  end(thread.threadId);
  await expect.element(screen.getByRole("button", { name: "Get " + name })).toBeEnabled();
  expect(sendTurn).toHaveBeenCalledTimes(2);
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

it("keeps the selected app and draft through provider settings, resuming once on return", async () => {
  using _agent = setupAgent();
  connected = false;
  ensure.mockResolvedValue({
    url: "t3code://vectorcraft.artcraft.invalid/",
    version: editors.find((a) => a.id === "vectorcraft")!.web!.version,
    checkedAt: 1000,
  });
  const other = nextThread();
  const drafts = useComposerDraftStore.getState();
  drafts.setPrompt(other, "Leave this here");
  const thread = nextThread();
  createThread.mockResolvedValueOnce(thread);
  await using screen = await render(<View id="vectorcraft" />);
  const router = screen.router!;
  const origin = router.state.location.href;
  try {
    await screen.getByRole("button", { name: "Get VectorCraft" }).click();
    const request = readConnectAi()!;
    request.onMoreProviders!(router);
    await vi.waitFor(() => expect(router.state.location.pathname).toBe("/settings/providers"));
    expect(readConnectAi()).toBeNull();
    expect(createThread).not.toHaveBeenCalled();
    provider = { instanceId: ProviderInstanceId.make("pi"), model: "test/qwen" };
    connected = true;
    await router.navigate({ href: origin, replace: true });
    await vi.waitFor(() => expect(sendTurn).toHaveBeenCalledOnce());
    completeConnectAi("chatgpt", model, request);
    expect(openModChat).toHaveBeenCalledExactlyOnceWith(router, thread);
    expect(sendTurn.mock.calls[0]![3].modelSelection).toEqual(provider);
    expect(sendTurn.mock.calls[0]![2].records[0].payload.installAppId).toBe("vectorcraft");
    expect(sendTurn.mock.calls[0]![1]).toMatch(/^Install \[VectorCraft\]\(/);
    expect(source).not.toHaveBeenCalled();
    expect(ensure).not.toHaveBeenCalled();
    expect(await acquireFromChat(thread, "vectorcraft", "get", () => false)).toMatchObject({
      status: "superseded",
    });
    end(thread.threadId);
    await vi.waitFor(() =>
      expect(screen.container.querySelector('[role="progressbar"]')).toBeNull(),
    );
    expect(ensure).toHaveBeenCalledExactlyOnceWith("vectorcraft", "weekly");
    expect(createThread).toHaveBeenCalledOnce();
    expect(sendTurn).toHaveBeenCalledOnce();
    expect(drafts.getComposerDraft(other)?.prompt).toBe("Leave this here");
  } finally {
    drafts.setPrompt(other, "");
  }
});

it.each(["dismiss", "stop", "navigate"])(
  "does not revive Get after %s in provider settings",
  async (exit) => {
    using _agent = setupAgent();
    connected = false;
    await using screen = await render(<div />);
    const router = screen.router!;
    const origin = router.state.location.href;
    const handle = startAppInstall("vectorcraft", () => true, { router });
    const resume = vi.fn();
    const result = handle.run(resume);
    const request = readConnectAi()!;
    request.onMoreProviders!(router);
    await vi.waitFor(() => expect(router.state.location.pathname).toBe("/settings/providers"));
    if (exit === "stop") handle.cancel();
    connected = exit !== "dismiss";
    await router.navigate({ href: exit === "navigate" ? "/elsewhere" : origin });
    expect(await result).toBe(false);
    connected = true;
    completeConnectAi("chatgpt", model, request);
    await router.navigate({ href: origin });
    expect(handle.signal.aborted).toBe(true);
    expect(resume).not.toHaveBeenCalled();
    expect(createThread).not.toHaveBeenCalled();
    expect(sendTurn).not.toHaveBeenCalled();
    expect(source).not.toHaveBeenCalled();
  },
);

it.each(["Continue", "Cancel"])(
  "holds an out-of-space install for %s in the same chat",
  async (action) => {
    using _agent = setupAgent();
    const thread = nextThread();
    createThread.mockResolvedValueOnce(thread);
    const handle = startAppInstall("opendaw", () => true);
    const resume = vi
      .fn()
      .mockResolvedValueOnce({
        status: "failed",
        detail: "There is insufficient storage. Do not delete personal files.",
      })
      .mockResolvedValueOnce({ status: "superseded", detail: "openDAW" });
    const result = handle.run(resume);
    await vi.waitFor(() => expect(sendTurn).toHaveBeenCalledOnce());
    const claim = () => acquireFromChat(thread, "opendaw", "get", () => false);
    expect((await claim()).status).toBe("failed");
    expect((await claim()).status).toBe("unavailable");
    end(thread.threadId);
    await using screen = await render(
      <GTProvider translations={{ en: {} }} locale="en">
        <TooltipProvider>
          <InstallStatus thread={thread} />
        </TooltipProvider>
      </GTProvider>,
    );
    await expect.element(screen.getByText("Local storage is unavailable or full.")).toBeVisible();
    expect(resume).toHaveBeenCalledOnce();
    expect(sendTurn).toHaveBeenCalledOnce();
    await screen.getByRole("button", { name: action }).click();
    if (action === "Continue") {
      await vi.waitFor(() => expect(sendTurn).toHaveBeenCalledTimes(2));
      expect(resume).toHaveBeenCalledOnce();
      expect((await claim()).status).toBe("superseded");
      end(thread.threadId);
      expect(await result).toBe(true);
      handle.finish("installed");
    } else {
      expect(await result).toBe(false);
      expect(handle.signal.aborted).toBe(true);
      expect(resume).toHaveBeenCalledOnce();
    }
    expect((await claim()).status).toBe("unavailable");
    expect(createThread).toHaveBeenCalledOnce();
  },
);

it("reports a failed tool separately from verified and cancelled siblings, without another install", async () => {
  using _agent = setupAgent();
  const thread = nextThread();
  createThread.mockResolvedValueOnce(thread);
  const app = startAppInstall("opendaw", () => true);
  const mod = startAppInstall("opendaw", () => true, { modId: "notes", name: "Notes" });
  const cancelled = startAppInstall("opendaw", () => true, { modId: "markers", name: "Markers" });
  const resume = vi.fn().mockResolvedValue({
    status: "failed",
    detail: "The automatic install did not finish. Check the app’s current state first.",
  });
  const result = app.run(resume);
  await vi.waitFor(() => expect(sendTurn).toHaveBeenCalledOnce());
  expect((await acquireFromChat(thread, "opendaw", "get", () => false)).status).toBe("failed");
  end(thread.threadId);
  await result;
  app.finish("unverified");
  cancelled.cancel();
  await using screen = await render(
    <GTProvider translations={{ en: {} }} locale="en">
      <TooltipProvider>
        <InstallStatus thread={thread} />
      </TooltipProvider>
    </GTProvider>,
  );
  await expect.element(screen.getByText("Not verified · openDAW")).toBeVisible();
  expect(screen.container.textContent).not.toMatch(/Markers|Use app|Retry/);
  mod.finish("installed");
  await expect.element(screen.getByText("Installed Notes")).toBeVisible();
  expect(screen.container.textContent).not.toMatch(/Use app|Edit app/);
  await expect.element(screen.getByText("Not verified · openDAW")).toBeVisible();
  expect(sendTurn).toHaveBeenCalledOnce();
  expect(resume).toHaveBeenCalledOnce();
});

it("routes VS Code (OSS) Get from My Apps search through Connect AI when disconnected and through the agent install with no folder picker when connected", async () => {
  using _agent = setupAgent();
  const codeServer = editors.find((entry) => entry.id === "code-server")!;
  await removeEditor(codeServer);
  source.mockClear();
  source.mockImplementation(async (request: { action: string; id?: string }) =>
    request.action === "open" && request.id === "code-server"
      ? { version: "4.150.0" }
      : { apps: [] },
  );
  try {
    // Missing AI: My Apps search -> Get opens Connect AI, starts no install, and dismissal cancels cleanly.
    connected = false;
    await using home = await render(
      <GTProvider translations={{ en: {} }} locale="en">
        <TooltipProvider>
          <LauncherHome entries={[]} initialPage="home" onOpenApp={vi.fn()} onOpenMods={vi.fn()} />
        </TooltipProvider>
      </GTProvider>,
    );
    await home.getByRole("searchbox", { name: "Search" }).fill("vs code");
    const getButton = home.getByRole("button", { name: "Get VS Code (OSS)", exact: true }).first();
    await expect.element(getButton).toBeVisible();
    await getButton.click();
    await vi.waitFor(() =>
      expect(readConnectAi()?.context).toBe("Connect AI to finish installing VS Code (OSS)"),
    );
    expect(source).not.toHaveBeenCalledWith(expect.objectContaining({ id: "code-server" }));
    closeConnectAi();
    await expect.element(getButton).toBeEnabled();
    connected = true;
    expect(createThread).not.toHaveBeenCalled();
    expect(source).not.toHaveBeenCalledWith(expect.objectContaining({ id: "code-server" }));

    // Connected AI: My Apps search -> Get creates one install chat and waits for agent_native_app_get.
    const thread = nextThread();
    createThread.mockResolvedValueOnce(thread);
    await getButton.click();
    await vi.waitFor(() => expect(sendTurn).toHaveBeenCalledOnce());
    expect(createThread).toHaveBeenCalledExactlyOnceWith(
      "Install VS Code (OSS)",
      null,
      expect.objectContaining({ environmentId: local, modelSelection: model }),
    );
    expect(openModChat).toHaveBeenCalledExactlyOnceWith(home.router, thread);
    expect(sendTurn.mock.calls[0]![2].records[0].payload.instructions).toContain(
      "agent_native_app_get " + JSON.stringify({ app: "code-server", action: "get" }),
    );
    expect(source).not.toHaveBeenCalledWith(
      expect.objectContaining({ action: "open", id: "code-server" }),
    );

    // Agent executes agent_native_app_get: opens code-server directly without any folder picker.
    const claimed = await acquireFromChat(thread, "code-server", "get", () => false);
    expect(claimed).toMatchObject({ status: "superseded", detail: "VS Code (OSS)" });
    end(thread.threadId);
    await expect
      .element(home.getByRole("button", { name: "Open VS Code (OSS)", exact: true }).first())
      .toBeVisible();
    expect(isAppInstalled("code-server")).toBe(true);
    expect(source).toHaveBeenCalledWith(
      expect.objectContaining({ action: "open", id: "code-server" }),
    );
    expect(source).not.toHaveBeenCalledWith(
      expect.objectContaining({ action: "codeServerPickProject" }),
    );

    // Reopen from My Apps search and from chat both open cleanly without AI or a folder picker.
    closeEditor("code-server");
    connected = false;
    source.mockClear();
    await home.getByRole("button", { name: "Open VS Code (OSS)", exact: true }).first().click();
    await vi.waitFor(() => expect(activeEditor()).toBe("code-server"));
    expect(source).toHaveBeenCalledWith({ action: "open", id: "code-server" });
    expect(source).not.toHaveBeenCalledWith(
      expect.objectContaining({ action: "codeServerPickProject" }),
    );

    closeEditor("code-server");
    source.mockClear();
    expect(await acquireById("code-server", "open", () => true)).toEqual({
      status: "opened",
      detail: "VS Code (OSS)",
    });
    expect(activeEditor()).toBe("code-server");
    expect(source).toHaveBeenCalledWith({ action: "open", id: "code-server" });
    expect(source).not.toHaveBeenCalledWith(
      expect.objectContaining({ action: "codeServerPickProject" }),
    );
  } finally {
    closeEditor("code-server");
    await removeEditor(codeServer);
  }
});

it("routes VS Code (OSS) Get from the Command Palette through the connected agent and reopens installed VS Code (OSS) without AI or a folder picker", async () => {
  using _agent = setupAgent();
  const codeServer = editors.find((entry) => entry.id === "code-server")!;
  await removeEditor(codeServer);
  source.mockClear();
  source.mockImplementation(async (request: { action: string; id?: string }) =>
    request.action === "open" && request.id === "code-server"
      ? { version: "4.150.0" }
      : { apps: [] },
  );
  function PaletteHarness() {
    const search = useLauncherSearch();
    return (
      <>
        {search("vs code").flatMap((group) =>
          group.items.flatMap((item) =>
            item.kind === "action" && item.value === "launcher:app:code-server"
              ? [
                  <button
                    key={`${group.value}:${item.value}`}
                    type="button"
                    onClick={() => void item.run()}
                  >
                    {`${group.value}:${item.title}`}
                  </button>,
                ]
              : [],
          ),
        )}
      </>
    );
  }
  try {
    await using screen = await render(
      <GTProvider translations={{ en: {} }} locale="en">
        <TooltipProvider>
          <LauncherPaletteCatalog>
            <PaletteHarness />
          </LauncherPaletteCatalog>
          <LauncherHome entries={[]} initialPage="store" onOpenApp={vi.fn()} onOpenMods={vi.fn()} />
        </TooltipProvider>
      </GTProvider>,
    );
    const storeButton = screen.getByRole("button", {
      name: "store-apps:VS Code (OSS)",
      exact: true,
    });
    await expect.element(storeButton).toBeVisible();

    const thread = nextThread();
    createThread.mockResolvedValueOnce(thread);
    await storeButton.click();
    await vi.waitFor(() => expect(sendTurn).toHaveBeenCalledOnce());
    expect(createThread).toHaveBeenCalledExactlyOnceWith(
      "Install VS Code (OSS)",
      null,
      expect.objectContaining({ environmentId: local, modelSelection: model }),
    );
    expect(source).not.toHaveBeenCalledWith(
      expect.objectContaining({ action: "open", id: "code-server" }),
    );
    expect(await acquireFromChat(thread, "code-server", "get", () => false)).toMatchObject({
      status: "superseded",
      detail: "VS Code (OSS)",
    });
    end(thread.threadId);
    await vi.waitFor(() => expect(isAppInstalled("code-server")).toBe(true));

    // Once installed, Command Palette lists VS Code (OSS) under My Apps and reopens it without AI.
    closeEditor("code-server");
    connected = false;
    source.mockClear();
    createThread.mockClear();
    const mineButton = screen.getByRole("button", { name: "my-apps:VS Code (OSS)", exact: true });
    await expect.element(mineButton).toBeVisible();
    await mineButton.click();
    await vi.waitFor(() => expect(activeEditor()).toBe("code-server"));
    expect(createThread).not.toHaveBeenCalled();
    expect(source).toHaveBeenCalledWith({ action: "open", id: "code-server" });
    expect(source).not.toHaveBeenCalledWith(
      expect.objectContaining({ action: "codeServerPickProject" }),
    );
  } finally {
    closeEditor("code-server");
    await removeEditor(codeServer);
  }
});
