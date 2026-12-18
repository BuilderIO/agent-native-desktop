import "~/index.css";
import { GTProvider } from "gt-react";
import { expect, it, vi } from "vite-plus/test";
import { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { Atom } from "effect/reactivity";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { environmentThreadDetails } from "~/state/threads";
import { environmentServerConfigsAtom } from "~/state/server";
import { primaryEnvironmentIdAtom } from "~/state/primaryEnvironment";
import { threadSelection } from "~/launcherThreadTabs";
import { closeConnectAi } from "~/lib/connectAi";
import { ProviderInstanceId } from "@t3tools/contracts";
import { useComposerDraftStore } from "~/composerDraftStore";
import { acquireFromChat } from "./installChat";
import { render } from "../../../test/render";
import { TooltipProvider } from "../ui/tooltip";
import { EditorModStore } from "./EditorModStore";
import { getModBatch, hasPendingGets } from "./reviewedGetQueue";
import { AppGet } from "./AppGet";
import {
  editors,
  activeEditor,
  setEditor,
  useLibrary,
  clearError,
  acquireForMod,
  isAppInstalled,
  removeEditor,
} from "./library";

const { source, createThread, sendTurn, openModChat } = vi.hoisted(() => ({
  source: vi.fn(),
  createThread: vi.fn(),
  sendTurn: vi.fn(),
  openModChat: vi.fn(),
}));
const remove = vi.hoisted(() => {
  const remove = vi.fn().mockResolvedValue(undefined);
  vi.stubGlobal("launcherPackages", { remove });
  return remove;
});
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

vi.unstubAllGlobals();

const local = EnvironmentId.make("local");
const model = { instanceId: ProviderInstanceId.make("codex"), model: "test" };
const connected = true;
let active = 0;
const controls = new Map<string, ReturnType<typeof makeTurn>>();
function makeTurn() {
  return Atom.make({ projection: { runs: [] as { userMessageId: string; status: string }[] } });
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
              providerInstances: { codex: { driver: "codex", enabled: true, config: {} } },
              projectSettingsOverrides: {},
            },
            providers: connected
              ? [
                  {
                    instanceId: model.instanceId,
                    driver: "codex",
                    displayName: "Codex",
                    enabled: true,
                    installed: true,
                    status: "ready",
                    auth: { status: "authenticated" },
                    models: [{ slug: model.model, name: "Test", isCustom: false }],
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
  sendTurn.mockImplementation(async (ref) => {
    const id = sendTurn.mock.calls.length === 1 ? "excalidraw" : "posthog";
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

it.each(["ready", "retry", "stopped"])(
  "settles early mod choices after leaving a first Store Get (%s)",
  async (outcome) => {
    using _agent = setupAgent();
    const thread = nextThread();
    createThread.mockResolvedValue(thread);
    sendTurn.mockImplementation(async (ref) => {
      await acquireFromChat(ref, "excalidraw", "get", () => false);
      end(ref.threadId);
    });
    const app = editors.find((a) => a.id === "excalidraw")!;
    expect(isAppInstalled(app.id)).toBe(false);
    const build = Promise.withResolvers<{ editionUrl: string } | { setupIssue: string }>();
    const names = ["Code window", "Fixed Dark Mode", "Present frames"];
    const installed: string[] = [];
    source.mockImplementation(async ({ action, ids }) => {
      if (action === "editorInstall") return build.promise;
      if (action === "reviewedInstall") installed.push(ids[0]);
      if (!action.startsWith("reviewed")) return {};
      const items = names.map((name) => {
        const id = app.id + ":" + outcome + name;
        const done = installed.includes(id);
        return {
          id,
          appId: app.id,
          name,
          description: name,
          canBatch: true,
          installed: done,
          canUndo: done,
          phase: done ? "installed" : "idle",
        };
      });
      return { reviewedStatus: { items, busy: false, canRetry: false } };
    });
    const choices = () => (
      <GTProvider translations={{ en: {} }} locale="en">
        <TooltipProvider>
          <View id={app.id} />
          <EditorModStore preparing={app} />
        </TooltipProvider>
      </GTProvider>
    );
    await using screen = await render(choices());
    const click = (name: string) => screen.getByRole("button", { name, exact: true }).click();
    try {
      await click("Get Excalidraw");
      await click("Get Code window");
      if (outcome === "retry") {
        await click("Cancel Code window");
        await vi.waitFor(() => expect(hasPendingGets(app.id)).toBe(false));
        await click("Retry Code window");
      }
      await click("Get Fixed Dark Mode");
      setEditor("figcraft", true);
      await screen.rerender(<div />);
      await screen.rerender(choices());
      await click("Get Present frames");
      expect(installed).toEqual([]);
      build.resolve(
        outcome !== "stopped"
          ? { editionUrl: "t3code://excalidraw.artcraft.invalid/" }
          : { setupIssue: "cancelled" },
      );
      await vi.waitFor(() => expect(hasPendingGets(app.id)).toBe(false));
      expect(isAppInstalled(app.id)).toBe(outcome !== "stopped");
      expect(installed).toEqual(
        outcome !== "stopped" ? names.map((name) => app.id + ":" + outcome + name) : [],
      );
      expect(getModBatch(app.id)?.items.map((row) => row.state)).toEqual(
        names.map(() => (outcome !== "stopped" ? "installed" : "cancelled")),
      );
      expect(activeEditor()).toBe("figcraft");
      expect(sendTurn).toHaveBeenCalledOnce();
    } finally {
      build.resolve({ setupIssue: "cancelled" });
      setEditor(null);
      expect(await removeEditor(app)).toBe(true);
      expect(remove).toHaveBeenCalledExactlyOnceWith(app.id);
      expect(isAppInstalled(app.id)).toBe(false);
    }
  },
);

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
