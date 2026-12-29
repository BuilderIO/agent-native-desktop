import {
  DESKTOP_WORKSPACES,
  DESKTOP_ORIGIN_ALLOWLIST,
  resolveWorkspaceApps,
  shellAppKey,
} from "@agent-native/shell";
import "~/index.css";
import { GTProvider } from "gt-react";
import { expect, it, vi } from "vite-plus/test";
import { configureDesktopAnalytics, setDesktopEventTransportForTest } from "~/lib/analytics";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { type TelemetryTrackInput } from "@t3tools/contracts/telemetry";
import * as Atom from "effect/reactivity/Atom";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { environmentThreadDetails, environmentThreadShells } from "~/state/threads";
import { environmentServerConfigsAtom, serverEnvironment } from "~/state/server";
import { primaryEnvironmentIdAtom } from "~/state/primaryEnvironment";
import {
  addChatSidebarTab,
  chatTabsFor,
  readSideChatKeys,
  useChatSidebarTabs,
} from "~/chatSidebarTabs";
import { threadSelection, useLauncherThreads } from "~/launcherThreadTabs";
import {
  readAppLaunch,
  readThreadLayout,
  rememberThreadLayout,
  markChatTabClosed,
} from "~/appChatStore";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { closeConnectAi, completeConnectAi, readConnectAi } from "~/lib/connectAi";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { setExploringWithoutAI, exploringWithoutAI } from "~/lib/appLauncher";
import { modContext } from "~/lib/appViewContext";
import { InstallTurnStatus, PendingInstalls } from "./InstallStatus";
import { LauncherHome } from "./LauncherHome";
import { LauncherPaletteCatalog, useLauncherSearch } from "../CommandPaletteLauncher";
import { useSyncExternalStore } from "react";
import { useComposerDraftStore } from "~/composerDraftStore";
import { acquireFromChat, claimInstallMod, isInstallThread, startAppInstall } from "./installChat";
import {
  closePendingModBatch,
  sessionForThread,
  matchesInstallRun,
  resolveAppInstallThread,
  startCatalogInstall,
  subscribeInstalls,
} from "./installSession";
import { fakeTimers, render } from "../../../test/render";
import { TooltipProvider } from "../ui/tooltip";
import { AppGet } from "./AppGet";
import { NativeExternalDetailMods } from "./NativeExternalMods";
import { claimModTool, runModInstall } from "./modInstall";
import { resolveModInstallThread } from "./modInstallProgress";
import {
  editors,
  acquire,
  acquireWorkspace,
  acquireById,
  closeEditor,
  noteModChanges,
  settleTabMods,
  liveTab,
  activeEditor,
  isAppInstalled,
  setWorkspaceInstalled,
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
const refreshProviders = vi.hoisted(() => vi.fn());
vi.mock("@t3tools/client-runtime/state/runtime", async (original) => {
  const actual = await original<typeof import("@t3tools/client-runtime/state/runtime")>();
  const runAtomCommand: typeof actual.runAtomCommand = (registry, command, input, ...rest) => {
    if ((command as unknown) !== serverEnvironment.refreshProviders)
      return actual.runAtomCommand(registry, command, input, ...rest);
    refreshProviders(input);
    return Promise.resolve({ _tag: "Success", value: undefined } as never);
  };
  return { ...actual, runAtomCommand };
});
const waiting = vi.hoisted(() => ({ threadId: "", hasPendingApprovals: false }));
vi.mock("~/state/entities", async (original) => {
  const actual = await original<typeof import("~/state/entities")>();
  return {
    ...actual,
    useQuietThreadShell: (ref: Parameters<typeof actual.useQuietThreadShell>[0]) => {
      const shell = actual.useQuietThreadShell(ref);
      return ref && ref.threadId === waiting.threadId ? waiting : shell;
    },
  };
});

const local = EnvironmentId.make("local");
const model = { instanceId: ProviderInstanceId.make("codex"), model: "test" };
let connected = true;
let provider = model;
const driverOf = () =>
  provider === model ? "codex" : provider.instanceId === "opencode" ? "opencode" : "pi";
let active = 0;
const controls = new Map<string, ReturnType<typeof makeTurn>>();
function makeTurn() {
  return Atom.make({
    projection: {
      runs: [] as { id?: string; userMessageId: string; status: string; queueHeld?: boolean }[],
      turnItems: [] as {
        runId: string;
        type: string;
        toolName?: string;
        failure?: { class: string; retryable: boolean; message: string };
      }[],
    },
  });
}
const nextThread = () => ({ environmentId: local, threadId: ThreadId.make("install-" + ++active) });
function end(
  threadId: string,
  status = "completed",
  items: (string | { type: "system_notice" })[] = [],
  failureClass?: string,
  code?: string,
) {
  const turn = sendTurn.mock.calls.findLast(([ref]) => ref.threadId === threadId)!;
  if (!controls.has(threadId)) controls.set(threadId, makeTurn());
  appAtomRegistry.set(controls.get(threadId)!, {
    projection: {
      runs: [{ id: "run", userMessageId: turn[3].messageId, status }],
      turnItems: [
        ...items.map((item) =>
          typeof item === "string"
            ? { runId: "run", type: "dynamic_tool", toolName: item }
            : { runId: "run", ...item },
        ),
        // The server closes every ended run with one.
        ...(failureClass ? [{ runId: "run", type: "checkpoint" }] : []),
        failureClass
          ? {
              runId: "run",
              type: "error",
              failure: { class: failureClass, code, retryable: !code, message: "/Users/private" },
            }
          : { runId: "run", type: "assistant_message" },
      ],
    },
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
                  driver: driverOf(),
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
                    driver: driverOf(),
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

function captureInstalls() {
  const events: TelemetryTrackInput[] = [];
  setDesktopEventTransportForTest(null);
  configureDesktopAnalytics({
    getPrimaryEnvironmentId: () => local,
    send: (_, input) => {
      if (input.event.startsWith("desktop.app.install")) events.push(input);
    },
  });
  return { events, [Symbol.dispose]: () => setDesktopEventTransportForTest(null) };
}

it.each([
  "dismiss",
  "stop",
  "creation failure",
  "failed turn",
  "no tool",
  "transport recovery",
  "transport exhausted",
  "usage limit",
  "expired sign-in",
  "tool before failure",
  "rejected send",
  "declined approval",
  "repair",
  "success",
])("measures one catalog Get from accepted selection through %s", async (scenario) => {
  using _agent = setupAgent();
  using capture = captureInstalls();
  const id =
    scenario === "transport recovery"
      ? "openpencil"
      : scenario === "transport exhausted"
        ? "opendesign"
        : "opendaw";
  const app = editors.find((entry) => entry.id === id)!;
  const thread = nextThread();
  const clock = vi.spyOn(Date, "now").mockReturnValue(1_000);
  // An account that fails before the installer starts must not block a plain Get.
  const withoutAgent = [
    "failed turn",
    "usage limit",
    "expired sign-in",
    "tool before failure",
    "transport exhausted",
  ].includes(scenario);
  if (scenario === "transport exhausted")
    source
      .mockResolvedValueOnce({})
      .mockResolvedValueOnce({
        editionUrl: `t3code://${app.id}.artcraft.invalid/`,
        activeVersion: "1.0",
      })
      .mockResolvedValueOnce({});
  else if (withoutAgent) source.mockResolvedValueOnce({ saved: true });
  connected = false;
  if (scenario === "creation failure")
    createThread.mockRejectedValueOnce(new Error("/Users/private"));
  else createThread.mockResolvedValue(thread);
  if (scenario === "rejected send")
    sendTurn.mockRejectedValueOnce(new Error("Offline /Users/private"));
  const install = startAppInstall(app.id, () => false, { catalog: true });
  const request = acquire(app, { current: () => false, install });
  const atSetup = capture.events.map((event) => event.event);
  const duplicate = startAppInstall(app.id, () => false);
  await acquire(app, { current: () => false, install: duplicate });
  clock.mockReturnValue(3_000);
  if (scenario === "dismiss") closeConnectAi();
  else {
    connected = true;
    completeConnectAi("chatgpt", model);
    if (scenario !== "creation failure") {
      await vi.waitFor(() => expect(sendTurn).toHaveBeenCalledOnce());
      if (scenario === "stop") end(thread.threadId, "interrupted");
      if (scenario === "failed turn") end(thread.threadId, "failed");
      if (scenario === "declined approval")
        appAtomRegistry.set(controls.get(thread.threadId)!, {
          projection: {
            runs: [
              {
                id: "run",
                rootNodeId: "root",
                userMessageId: sendTurn.mock.calls[0]![3].messageId,
                status: "failed",
              },
            ],
            runtimeRequests: [{ nodeId: "root" }],
            turnItems: [],
          },
        } as never);
      if (scenario === "expired sign-in")
        end(thread.threadId, "failed", [], "provider_error", "api_error_401");
      if (scenario === "no tool") {
        end(thread.threadId);
        await vi.waitFor(() => expect(sendTurn).toHaveBeenCalledTimes(2));
        end(thread.threadId);
      }
      const fail = () =>
        end(
          thread.threadId,
          "failed",
          scenario === "tool before failure" ? ["agent_native_app_get"] : [],
          scenario === "usage limit" ? "usage_limit" : "transport_error",
        );
      if (scenario === "usage limit" || scenario === "tool before failure") fail();
      if (scenario === "transport recovery" || scenario === "transport exhausted") {
        fail();
        await vi.waitFor(() => expect(sendTurn).toHaveBeenCalledTimes(2));
        expect(sendTurn.mock.calls[1]![0]).toEqual(thread);
        expect(source).not.toHaveBeenCalled();
        if (scenario === "transport exhausted") fail();
      }
      if (scenario === "repair" || scenario === "success" || scenario === "transport recovery") {
        if (scenario === "repair") {
          source.mockResolvedValueOnce({
            setupIssue: "failed",
            setupError: "Rust nightly missing in /Users/private",
          });
          expect(await acquireFromChat(thread, app.id, "get", () => false)).toMatchObject({
            status: "failed",
          });
          end(thread.threadId);
          await vi.waitFor(() => expect(sendTurn).toHaveBeenCalledTimes(2));
        }
        if (scenario === "transport recovery") {
          source
            .mockResolvedValueOnce({})
            .mockResolvedValueOnce({
              editionUrl: `t3code://${app.id}.artcraft.invalid/`,
              activeVersion: "1.0",
            })
            .mockResolvedValueOnce({});
        } else source.mockResolvedValueOnce({ saved: true });
        expect(await acquireFromChat(thread, app.id, "get", () => false)).toMatchObject({
          installed: true,
        });
        if (scenario === "transport recovery") {
          expect(
            source.mock.calls.filter(([r]) => r.action === "editorInstall" && r.id === app.id),
          ).toHaveLength(1);
        }
        clock.mockReturnValue(7_000);
        end(thread.threadId);
      }
    }
  }
  await request;
  const outcome =
    scenario === "dismiss" || scenario === "stop"
      ? "install_cancelled"
      : withoutAgent ||
          scenario === "repair" ||
          scenario === "success" ||
          scenario === "transport recovery"
        ? "installed"
        : scenario === "no tool"
          ? "install_unverified"
          : "install_failed";
  expect(capture.events.map((event) => event.event)).toEqual([
    "desktop.app.install_started",
    "desktop.app." + outcome,
  ]);
  expect(atSetup).toEqual(["desktop.app.install_started"]);
  const terminal = capture.events[1]?.properties;
  expect(capture.events[0]?.properties?.installAttempts).toBeUndefined();
  expect(terminal?.installAttempts).toBe(
    scenario === "repair" ? "multiple" : outcome === "installed" ? "once" : "none",
  );
  expect(terminal?.installRecovery).toBe(
    scenario.startsWith("transport")
      ? "provider_retry"
      : scenario === "no tool"
        ? "tool_redirect"
        : scenario === "repair"
          ? "installer_retry"
          : undefined,
  );
  if (scenario === "no tool") expect(terminal?.errorCategory).toBeUndefined();
  if (scenario === "creation failure")
    expect(capture.events[1]?.properties?.errorCategory).toBe("install_thread");
  if (scenario === "rejected send")
    expect(capture.events[1]?.properties?.errorCategory).toBe("turn_send");
  if (withoutAgent) {
    expect(sendTurn).toHaveBeenCalledTimes(scenario === "transport exhausted" ? 2 : 1);
    expect(isAppInstalled(app.id)).toBe(true);
    expect(terminal?.errorCategory).toBeUndefined();
  }
  if (scenario === "declined approval") {
    expect(source).not.toHaveBeenCalled();
    expect(terminal?.errorCategory).toBe("provider_turn");
  }
  expect(capture.events[1]?.properties).toMatchObject({
    appId: app.id,
    source: "store",
    durationMs: outcome === "installed" && !withoutAgent ? 6_000 : 2_000,
  });
  expect(JSON.stringify(capture.events)).not.toContain("private");
});

it.each(["no receipt", "verified", "removed", "stopped", "completed"])(
  "measures the Store receipt independently of a stalled agent (%s)",
  async (scenario) => {
    using _agent = setupAgent();
    using capture = captureInstalls();
    using _timers = fakeTimers();
    const workspace = resolveWorkspaceApps(
      DESKTOP_WORKSPACES,
      DESKTOP_ORIGIN_ALLOWLIST,
    ).entries.find((entry) => entry.catalogId === "calendar-2")!;
    const thread = nextThread();
    createThread.mockResolvedValueOnce(thread);
    const install = startAppInstall("calendar-2", () => false, { workspace, fromEditor: false });
    const request = acquireWorkspace(workspace, install, vi.fn());
    const mod = startAppInstall("calendar-2", () => false, { modId: "week-view" });
    const queued = mod.run();
    await vi.advanceTimersByTimeAsync(0);
    expect(sendTurn).toHaveBeenCalledOnce();
    expect(await acquireFromChat(thread, "mail-2", "get", () => false)).toEqual({
      status: "unavailable",
    });
    if (scenario === "no receipt") {
      // Registration alone cannot establish which request installed the app.
      setWorkspaceInstalled(workspace, true);
    } else {
      expect(await acquireFromChat(thread, "calendar-2", "get", () => false)).toMatchObject({
        installed: true,
      });
      if (scenario === "removed") setWorkspaceInstalled(workspace, false);
      if (scenario === "stopped") install.cancel();
      if (scenario === "completed") end(thread.threadId);
    }
    await vi.advanceTimersByTimeAsync(scenario === "completed" ? 0 : 30 * 60_000);
    const installed = scenario === "verified" || scenario === "completed";
    const key = scopedThreadKey(thread);
    if (installed)
      expect(readAppLaunch(key)).toMatchObject({ workspace: { catalogId: "calendar-2" } });
    else expect(readAppLaunch(key)).toBeUndefined();
    expect(readThreadLayout(key)?.active).toBe(
      installed ? "workspace:" + shellAppKey(workspace) : undefined,
    );
    expect(await request).toBe(installed);
    expect(install.signal.aborted).toBe(!installed);
    expect(sendTurn).toHaveBeenCalledTimes(installed ? 2 : 1);
    if (installed) {
      expect(claimInstallMod(thread, "mail-2", "week-view")).toBe(false);
      expect(claimInstallMod(thread, "calendar-2", "week-view")).toBe(true);
      end(thread.threadId);
    }
    expect(await queued).toBe(installed);
    if (installed) mod.finish("installed");
    expect(capture.events.map((input) => input.event)).toEqual([
      "desktop.app.install_started",
      scenario === "stopped"
        ? "desktop.app.install_cancelled"
        : installed
          ? "desktop.app.installed"
          : "desktop.app.install_unverified",
    ]);
    expect(capture.events[1]?.properties?.installAttempts).toBe(
      scenario === "no receipt" ? "none" : "once",
    );
    if (scenario === "stopped" || scenario === "completed")
      expect(capture.events[1]?.properties?.stage).toBeUndefined();
    else
      expect(capture.events[1]?.properties).toMatchObject({
        durationMs: 30 * 60_000,
        stage: "agent_timeout",
      });
    setWorkspaceInstalled(workspace, false);
  },
);

it("measures one catalog Get for a built-in workspace using only its public id", async () => {
  using _agent = setupAgent();
  using capture = captureInstalls();
  const workspace = resolveWorkspaceApps(DESKTOP_WORKSPACES, DESKTOP_ORIGIN_ALLOWLIST).entries.find(
    (entry) => entry.catalogId === "calendar-2",
  )!;
  const thread = nextThread();
  createThread.mockResolvedValueOnce(thread);
  const install = startAppInstall("calendar-2", () => false, { workspace, fromEditor: false });
  const request = acquireWorkspace(workspace, install, vi.fn());
  await vi.waitFor(() => expect(sendTurn).toHaveBeenCalledOnce());
  expect(await acquireFromChat(thread, "calendar-2", "get", () => false)).toMatchObject({
    installed: true,
  });
  end(thread.threadId);
  expect(await request).toBe(true);
  expect(capture.events.map((input) => input.event)).toEqual([
    "desktop.app.install_started",
    "desktop.app.installed",
  ]);
  for (const input of capture.events)
    expect(input.properties).toMatchObject({
      appId: "calendar-2",
      appKind: "workspace",
      source: "store",
    });
  expect(JSON.stringify(capture.events)).not.toContain(workspace.profileId);
});

// The turns the dispatcher sent, shown as the timeline shows them: each outcome in its own turn.
function Timeline({ thread }: { thread: { environmentId: EnvironmentId; threadId: ThreadId } }) {
  // The count is the dependency the compiler can see; the mock's calls are mutable.
  const sent = useSyncExternalStore(subscribeInstalls, () => sendTurn.mock.calls.length);
  return (
    <GTProvider translations={{ en: {} }} locale="en">
      <TooltipProvider>
        {sendTurn.mock.calls
          .slice(0, sent)
          .filter(([ref]) => ref.threadId === thread.threadId)
          .map(([, , context, options]) => (
            <div key={options.messageId} data-testid={options.messageId}>
              <InstallTurnStatus
                thread={thread}
                message={{ id: options.messageId, role: "user", runId: "run", context }}
              />
            </div>
          ))}
        <PendingInstalls thread={thread} />
      </TooltipProvider>
    </GTProvider>
  );
}

function Repair() {
  const { fixWithAI } = useLibrary();
  return fixWithAI ? <button onClick={fixWithAI}>Fix with AI</button> : null;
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
        <Repair />
      </TooltipProvider>
    </GTProvider>
  );
}

it("says on the Get button that the agent is waiting for approval", async () => {
  using _agent = setupAgent();
  const thread = nextThread();
  createThread.mockResolvedValue(thread);
  Object.assign(waiting, { threadId: thread.threadId, hasPendingApprovals: true });
  await using screen = await render(<View id="excalidraw" />);
  try {
    await screen.getByRole("button", { name: "Get Excalidraw" }).click();
    await screen.getByRole("button", { name: "Waiting for approval", exact: true }).click();
    expect(openModChat).toHaveBeenCalledExactlyOnceWith(screen.router, thread);
    await screen.getByRole("button", { name: "Cancel Excalidraw" }).click();
    await expect.element(screen.getByRole("button", { name: "Get Excalidraw" })).toBeVisible();
  } finally {
    Object.assign(waiting, { threadId: "", hasPendingApprovals: false });
  }
});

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
  expect(openModChat).not.toHaveBeenCalled();
  await screen.getByRole("button", { name: "View progress" }).click();
  expect(openModChat).toHaveBeenCalledExactlyOnceWith(screen.router, thread);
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

it("retains a verified Ghostty install as the app chat and rejects old Store runs", async () => {
  using _agent = setupAgent();
  const thread = nextThread();
  const key = scopedThreadKey(thread);
  createThread.mockResolvedValueOnce(thread);
  source.mockResolvedValue({
    nativeExternal: { id: "ghostty", installed: true, running: true, version: "1.4.0", mods: [] },
  });
  await using screen = await render(<View id="ghostty" />);
  await screen.getByRole("button", { name: "Get Ghostty" }).click();
  await vi.waitFor(() => expect(sendTurn).toHaveBeenCalledOnce());
  expect(openModChat).not.toHaveBeenCalled();
  await screen.getByRole("button", { name: "View progress" }).click();
  expect(openModChat).toHaveBeenCalledExactlyOnceWith(screen.router, thread);
  expect(readAppLaunch(key)).toBeFalsy();
  expect(await acquireFromChat(thread, "ghostty", "get", () => true)).toMatchObject({
    installed: true,
  });
  end(thread.threadId);
  await vi.waitFor(() => expect(readAppLaunch(key)).toEqual({ editor: "ghostty" }));
  expect(activeEditor()).toBe("ghostty");
  closeEditor("ghostty");
  const store = sendTurn.mock.calls[0]!;
  const runs = [
    { id: "install", userMessageId: store[3].messageId, status: "running" },
    { id: "chat", userMessageId: "later", status: "running" },
  ];
  const messages = runs.map(({ id, userMessageId }) => ({
    id: userMessageId,
    runId: id,
    role: "user",
    context: id === "install" ? store[2] : undefined,
  }));
  const projection = { runs, messages, turnItems: [] };
  appAtomRegistry.set(controls.get(thread.threadId)!, { projection });
  const shell = Atom.make({ source: { activeRunId: "chat" } });
  vi.spyOn(environmentThreadShells, "quietThreadShellAtom").mockReturnValue(shell as never);
  expect(isInstallThread(thread)).toBe(false);
  expect(await matchesInstallRun(thread, "install")).toBe(false);
  expect(await matchesInstallRun(thread, "chat")).toBe(true);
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
  threadSelection.current = scopedThreadKey(other);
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
    expect(await background(thread)).toMatchObject({
      status: "superseded",
      installed: true,
      background: true,
    });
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
    await expect.element(screen.getByRole("progressbar")).not.toBeInTheDocument();
    expect(readThreadLayout(scopedThreadKey(thread))).toMatchObject({
      active: "editor:opendaw",
      tabs: ["editor:opendaw"],
      chat: true,
    });
    expect(drafts.getComposerDraft(other)?.prompt).toBe("Keep this draft");
    expect(openModChat).not.toHaveBeenCalled();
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

it.each(["failed turn", "rejected send"])(
  "releases Get without reconnecting a signed-in account after a %s",
  async (failure) => {
    using _agent = setupAgent();
    const thread = nextThread();
    createThread.mockResolvedValueOnce(thread);
    if (failure === "rejected send") sendTurn.mockRejectedValueOnce(new Error("offline"));
    else source.mockResolvedValueOnce({ setupIssue: "failed" });
    await using screen = await render(<View id="pireel" />);
    const get = screen.getByRole("button", { name: "Get Pireel" });
    await get.click();
    await vi.waitFor(() => expect(sendTurn).toHaveBeenCalledOnce());
    if (failure === "failed turn") end(thread.threadId, "failed");
    await expect.element(get).toBeEnabled();
    expect(readConnectAi()).toBeFalsy();
    expect(await resolveAppInstallThread("pireel")).toBeNull();
    // The installer still runs once without AI, and its own failure ends the Get.
    expect(source).toHaveBeenCalledTimes(failure === "failed turn" ? 1 : 0);
    expect(sendTurn).toHaveBeenCalledOnce();
  },
);

it("cancels skipped setup permanently and reconnects a signed-out turn without losing notes", async () => {
  using capture = captureInstalls();
  using _agent = setupAgent();
  const thread = nextThread();
  createThread.mockResolvedValue(thread);
  connected = false;
  await using screen = await render(<View id="pireel" />);
  const get = screen.getByRole("button", { name: "Get Pireel" });
  source.mockRejectedValueOnce(new Error("Build failed"));
  await get.click();
  await screen.getByRole("button", { name: "Fix with AI" }).click();
  expect(source).toHaveBeenCalledOnce();
  source.mockClear();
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
  await screen.rerender(<Timeline thread={thread} />);
  expect(screen.container.querySelector("[role=status]")).toBeNull();
  connected = false;
  end(thread.threadId, "failed");
  await screen.getByRole("button", { name: "Connect AI" }).click();
  await vi.waitFor(() => expect(readConnectAi()).toBeTruthy());
  connected = true;
  completeConnectAi("chatgpt", model);
  await vi.waitFor(() => expect(sendTurn).toHaveBeenCalledTimes(2));
  appAtomRegistry.set(controls.get(thread.threadId)!, {
    projection: {
      runs: [
        { id: "old", status: "running", userMessageId: sendTurn.mock.calls[0]![3].messageId },
        { id: "current", status: "running", userMessageId: sendTurn.mock.calls[1]![3].messageId },
      ],
      turnItems: [],
    },
  });
  expect(await matchesInstallRun(thread, "old")).toBe(false);
  expect(await matchesInstallRun(thread, "current")).toBe(true);
  expect(createThread).toHaveBeenCalledOnce();
  expect(source).not.toHaveBeenCalled();
  source.mockResolvedValue({ saved: true });
  await acquireFromChat(thread, "pireel", "get", () => false);
  end(thread.threadId);
  await screen.rerender(<Timeline thread={thread} />);
  expect(screen.container.textContent).not.toMatch(/Use app|Installed/);
  expect(source).toHaveBeenCalledOnce();
  await vi.waitFor(() =>
    expect(capture.events.at(-1)?.properties).toMatchObject({
      installRecovery: "reconnect",
      installAttempts: "once",
    }),
  );
  expect(drafts.getComposerDraft(thread)?.prompt).toBe("Keep my notes");
  drafts.setPrompt(thread, "");
});

it.each(["reconnects", "dismisses"])(
  "rechecks a refused sign-in that still shows as connected, then %s",
  async (choice) => {
    using capture = captureInstalls();
    using _agent = setupAgent();
    const thread = nextThread();
    createThread.mockResolvedValue(thread);
    refreshProviders.mockImplementationOnce(() => {
      connected = false;
    });
    await using screen = await render(<View id="pireel" />);
    await screen.getByRole("button", { name: "Get Pireel" }).click();
    await vi.waitFor(() => expect(sendTurn).toHaveBeenCalledOnce());
    await screen.rerender(<Timeline thread={thread} />);
    end(thread.threadId, "failed", [], "provider_error", "api_error_401");
    await screen.getByRole("button", { name: "Connect AI" }).click();
    await vi.waitFor(() => expect(readConnectAi()).toBeTruthy());
    expect(refreshProviders).toHaveBeenCalledExactlyOnceWith({
      environmentId: local,
      input: { instanceId: model.instanceId, refreshModels: true },
    });
    expect(sendTurn).toHaveBeenCalledOnce();

    if (choice === "dismisses") {
      closeConnectAi();
      await vi.waitFor(() =>
        expect(capture.events.at(-1)?.event).toBe("desktop.app.install_cancelled"),
      );
      connected = true;
      completeConnectAi("chatgpt", model);
      expect(sendTurn).toHaveBeenCalledOnce();
      expect(source).not.toHaveBeenCalled();
      return;
    }
    connected = true;
    completeConnectAi("chatgpt", model);
    await vi.waitFor(() => expect(sendTurn).toHaveBeenCalledTimes(2));
    expect(createThread).toHaveBeenCalledOnce();
    source.mockResolvedValue({ saved: true });
    await acquireFromChat(thread, "pireel", "get", () => false);
    end(thread.threadId);
    await vi.waitFor(() =>
      expect(capture.events.at(-1)?.properties).toMatchObject({
        installRecovery: "reconnect",
        installAttempts: "once",
      }),
    );
    expect(source).toHaveBeenCalledOnce();
    expect(sendTurn).toHaveBeenCalledTimes(2);
  },
);

it("offers Connect AI on the Store card when a refused sign-in pauses Get", async () => {
  using _agent = setupAgent();
  const thread = nextThread();
  createThread.mockResolvedValue(thread);
  refreshProviders.mockImplementationOnce(() => {
    connected = false;
  });
  await using screen = await render(<View id="pireel" />);
  await screen.getByRole("button", { name: "Get Pireel" }).click();
  await vi.waitFor(() => expect(sendTurn).toHaveBeenCalledOnce());
  await expect.element(screen.getByRole("button", { name: "View progress" })).toBeVisible();
  end(thread.threadId, "failed", [], "provider_error", "api_error_401");
  await screen.getByRole("button", { name: "Connect AI" }).click();
  await vi.waitFor(() => expect(readConnectAi()).toBeTruthy());
  expect(sendTurn).toHaveBeenCalledOnce();
  connected = true;
  completeConnectAi("chatgpt", model);
  await vi.waitFor(() => expect(sendTurn).toHaveBeenCalledTimes(2));
  await expect.element(screen.getByRole("button", { name: "View progress" })).toBeVisible();
  end(thread.threadId, "cancelled");
});

it("keeps a missing foreground guest distinct from an intentional background install", async () => {
  using _agent = setupAgent();
  const thread = nextThread();
  createThread.mockResolvedValueOnce(thread);
  source.mockResolvedValue({ saved: true, version: "1" });
  // The install conversation stays selected, but no launcher guest slot is mounted.
  await using screen = await render(<View id="pireel" />);
  await screen.getByRole("button", { name: "Get Pireel" }).click();
  await screen.getByRole("button", { name: "View progress" }).click();
  await vi.waitFor(() => expect(sendTurn).toHaveBeenCalledOnce());
  try {
    const result = await acquireFromChat(thread, "pireel", "get", () => true);
    expect(activeEditor()).toBe("pireel");
    expect(result).toMatchObject({ status: "superseded", installed: true });
    expect(result).not.toHaveProperty("background");
  } finally {
    end(thread.threadId);
    closeEditor("pireel");
  }
});

it("rejects stale Store calls after restart while allowing a later ordinary turn", async () => {
  const thread = nextThread();
  const messages = [
    {
      id: "selection",
      role: "user",
      runId: "store",
      context: { records: [modContext("Art", "Get Art", "art")] },
    },
    { id: "followup", role: "user", runId: "ordinary" },
  ];
  const detail = Atom.make({
    projection: {
      runs: [
        ...messages.map(({ id, runId }) => ({ id: runId, userMessageId: id, status: "running" })),
        { id: "unloaded", userMessageId: "missing", status: "running" },
        { id: "ended", userMessageId: "followup", status: "cancelled" },
      ],
      messages,
    },
  });
  using _detail = vi
    .spyOn(environmentThreadDetails, "quietThreadAtom")
    .mockReturnValue(detail as never);
  expect(await matchesInstallRun(thread, "store")).toBe(false);
  expect(await matchesInstallRun(thread, undefined)).toBe(false);
  expect(await matchesInstallRun(thread, "unloaded")).toBe(false);
  expect(await matchesInstallRun(thread, "ended")).toBe(false);
  expect(await matchesInstallRun(thread, "ordinary")).toBe(true);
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
    projection: {
      runs: [
        { id: "unrelated", userMessageId: "regular-chat", status: "running" },
        { id: "owned", userMessageId: messageId, status: "running" },
      ],
      turnItems: [],
    },
  });
  expect(await matchesInstallRun(thread, "unrelated")).toBe(false);
  expect(await matchesInstallRun(thread, undefined)).toBe(false);
  expect(await matchesInstallRun(thread, "owned")).toBe(true);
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
  expect(await matchesInstallRun(thread, "owned")).toBe(false);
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

it.each([
  [
    "Handy",
    "Quit Handy and move native-apps/handy/profile to a safe place to keep your earlier files. Then try again.",
  ],
  [
    "Handy",
    "A newer Handy used this library. Update Agent-Native or install the latest Handy from its publisher.",
  ],
  ["Handy", "Handy has changed. Keep your current version and update Agent-Native."],
  ["Handy", "Quit Handy first, then try again in Agent-Native."],
  [
    "Handy",
    "Agent-Native found a separate Handy library. Use the copy that created it to keep your history and settings.",
  ],
  [
    "Handy",
    "Handy is already installed outside Agent-Native. Use that copy to keep your login settings unchanged.",
  ],
  [
    "OpenWhispr",
    "Quit OpenWhispr first, then open it from Agent-Native. Keep “Launch at login” off in OpenWhispr. Starting at login opens it without the notes you keep in Agent-Native.",
  ],
  [
    "OpenWhispr",
    "Quit OpenWhispr first, then open it from Agent-Native. Keep “Launch at login” off in OpenWhispr.",
  ],
  [
    "OpenWhispr",
    "OpenWhispr’s library changed. Restore the original library and its installation records before opening it again.",
  ],
  ["OpenWhispr", "Could not check for other copies of OpenWhispr."],
  [
    "OpenWhispr",
    "OpenWhispr or its data is already on this Mac. Use your existing copy to keep your notes together.",
  ],
  ["OpenWhispr", "This profile needs a newer version of OpenWhispr. Both tools are off."],
])("shows the %s Get refusal without AI repair: %s", async (name, reason) => {
  const id = name.toLowerCase();
  using _agent = setupAgent();
  connected = false;
  source.mockImplementation(async ({ action }) => {
    if (action === "localList") return { apps: [] };
    if (action === "nativeExternalInstall")
      throw new Error("Error invoking remote method 'desktop:launcher-source': Error: " + reason);
    return { nativeExternal: { id, installed: false, running: false, mods: [] } };
  });
  await using screen = await render(
    <GTProvider translations={{ en: {} }} locale="en">
      <TooltipProvider>
        <LauncherHome entries={[]} initialPage="home" onOpenApp={vi.fn()} onOpenMods={vi.fn()} />
      </TooltipProvider>
    </GTProvider>,
  );
  try {
    await screen.getByRole("searchbox", { name: "Search" }).fill(name);
    await screen
      .getByRole("button", { name: `Get ${name}`, exact: true })
      .first()
      .click();
    await expect.element(screen.getByText(reason, { exact: true })).toBeVisible();
    expect(screen.getByRole("button", { name: "Connect AI", exact: true }).query()).toBeNull();
    expect(readConnectAi()).toBeNull();
    expect(sendTurn).not.toHaveBeenCalled();
    expect(isAppInstalled(id)).toBe(false);
  } finally {
    clearError();
  }
});

it("offers Retry when the GridCraft release is unavailable", async () => {
  using _agent = setupAgent();
  connected = false;
  const missing = new Error("The Agent Native download is unavailable. Try again later.");
  ensure.mockRejectedValueOnce(missing).mockRejectedValueOnce(missing);
  await using screen = await render(
    <GTProvider translations={{ en: {} }} locale="en">
      <TooltipProvider>
        <LauncherHome entries={[]} initialPage="home" onOpenApp={vi.fn()} onOpenMods={vi.fn()} />
      </TooltipProvider>
    </GTProvider>,
  );
  try {
    await screen.getByRole("searchbox", { name: "Search" }).fill("GridCraft");
    await screen.getByRole("button", { name: "Get GridCraft", exact: true }).first().click();
    await expect.element(screen.getByText("Could not download GridCraft")).toBeVisible();
    expect(screen.getByRole("button", { name: "Connect AI", exact: true }).query()).toBeNull();
    expect(ensure).toHaveBeenCalledExactlyOnceWith("gridcraft", "weekly");
    await screen.getByRole("button", { name: "Retry", exact: true }).click();
    await vi.waitFor(() => expect(ensure).toHaveBeenCalledTimes(2));
    await expect.element(screen.getByText("Could not download GridCraft")).toBeVisible();
    expect(isAppInstalled("gridcraft")).toBe(false);
  } finally {
    clearError();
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
    ensure.mockRejectedValueOnce(new Error("Download failed"));
    await screen.getByRole("button", { name: "Get VectorCraft" }).click();
    await screen.getByRole("button", { name: "Fix with AI" }).click();
    expect(ensure).toHaveBeenCalledOnce();
    ensure.mockClear();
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
    expect(openModChat).not.toHaveBeenCalled();
    await expect.element(screen.getByRole("button", { name: "View progress" })).toBeVisible();
    expect(sendTurn.mock.calls[0]![3].modelSelection).toEqual(provider);
    expect(sendTurn.mock.calls[0]![2].records[0].payload.installAppId).toBe("vectorcraft");
    expect(sendTurn.mock.calls[0]![1]).toMatch(/^Install \[VectorCraft\]\(/);
    expect(source).not.toHaveBeenCalled();
    expect(ensure).not.toHaveBeenCalled();
    expect(await acquireFromChat(thread, "vectorcraft", "get", () => false)).toMatchObject({
      status: "superseded",
      installed: true,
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
    await using screen = await render(<Timeline thread={thread} />);
    await expect.element(screen.getByText(/Local storage is unavailable or full\./)).toBeVisible();
    expect(resume).toHaveBeenCalledOnce();
    expect(sendTurn).toHaveBeenCalledOnce();
    await screen.getByRole("button", { name: new RegExp("^" + action) }).click();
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

it("installs without AI after space is freed when the turn also failed", async () => {
  using _agent = setupAgent();
  const thread = nextThread();
  createThread.mockResolvedValueOnce(thread);
  const handle = startCatalogInstall("opendaw", () => true, {});
  const resume = vi
    .fn()
    .mockResolvedValueOnce({
      status: "failed",
      detail: "There is insufficient storage. Do not delete personal files.",
    })
    .mockResolvedValueOnce({ status: "superseded", detail: "openDAW" });
  const result = handle.run(resume, () => true);
  await vi.waitFor(() => expect(sendTurn).toHaveBeenCalledOnce());
  await acquireFromChat(thread, "opendaw", "get", () => false);
  end(thread.threadId, "failed");
  await using screen = await render(<Timeline thread={thread} />);
  await screen.getByRole("button", { name: /^Continue/ }).click();
  expect(await result).toBe(true);
  handle.finish("installed");
  expect(resume).toHaveBeenCalledTimes(2);
  expect(sendTurn).toHaveBeenCalledOnce();
});

it("keeps an app Get for customizing or a mod with the agent when its turn fails", async () => {
  using _agent = setupAgent();
  const thread = nextThread();
  createThread.mockResolvedValueOnce(thread);
  const handle = startAppInstall("opendaw", () => true);
  const resume = vi.fn();
  const result = handle.run(resume);
  await vi.waitFor(() => expect(sendTurn).toHaveBeenCalledOnce());
  end(thread.threadId, "failed", [], "usage_limit");
  expect(await result).toBe(false);
  expect(resume).not.toHaveBeenCalled();
  expect(handle.failureCategory).toBe("usage_limit");
  handle.finish("unverified");
});

it("does not replay a Get after the provider exhausts the available models", async () => {
  using _agent = setupAgent();
  const thread = nextThread();
  createThread.mockResolvedValueOnce(thread);
  const handle = startAppInstall("opendaw", () => true, { modId: "notes", name: "Notes" });
  const result = handle.run();
  await vi.waitFor(() => expect(sendTurn).toHaveBeenCalledOnce());
  end(thread.threadId, "failed", [], "provider_error", "model_unavailable");
  expect(await result).toBe(false);
  expect(sendTurn).toHaveBeenCalledOnce();
  expect(handle.failureCategory).toBe("provider_error");
  handle.finish("unverified");
});

it.each(["installed", "unverified", "reload", "review"] as const)(
  "offers a supported change only on the final verified mod after a sibling is %s",
  async (outcome) => {
    using _agent = setupAgent();
    const thread = nextThread();
    createThread.mockResolvedValueOnce(thread);
    const first = startAppInstall("plannotator", () => true, { modId: "check-anchors" });
    const last = startAppInstall("plannotator", () => true, { modId: "check-overlaps" });
    const start = first.run();
    await vi.waitFor(() => expect(sendTurn).toHaveBeenCalledOnce());
    const instructions = (index: number) =>
      sendTurn.mock.calls[index]![2].records[0].payload.instructions;
    expect(instructions(0)).toContain("More selections are queued");
    expect(instructions(0)).not.toContain("say what you installed by name");
    expect(claimInstallMod(thread, "plannotator", "check-anchors")).toBe(true);
    end(thread.threadId);
    await start;
    first.finish(outcome);
    const finish = last.run();
    await vi.waitFor(() => expect(sendTurn).toHaveBeenCalledTimes(2));
    if (outcome === "installed") {
      expect(instructions(1)).toContain("one concrete thing to try");
      expect(instructions(1)).toContain("how the new feature works");
      expect(instructions(1)).toContain("ask what they’d like to change");
      expect(instructions(1)).toContain("Never offer source edits");
      expect(instructions(1)).toContain("Settings → Display → Text size");
      expect(instructions(1)).toContain("app_set_setting");
      expect(instructions(1)).not.toContain("Appearance");
      expect(instructions(1)).not.toContain("guide the user through settings");
      expect(instructions(1)).not.toContain("Optional change");
    } else {
      expect(instructions(1)).toContain("Report the mixed results");
      expect(instructions(1)).not.toContain("say what you installed by name");
    }
    expect(claimInstallMod(thread, "plannotator", "check-overlaps")).toBe(true);
    end(thread.threadId);
    await finish;
    last.finish("installed");
    expect(sendTurn).toHaveBeenCalledTimes(2);
  },
);

it.each([
  ["plannotator", "Jump between edits that touch the same words"],
  ["ghostty", "Select an error"],
] as const)("grounds %s suggestions in its actual workflow and available mods", async (id, mod) => {
  using _agent = setupAgent();
  const thread = nextThread();
  createThread.mockResolvedValueOnce(thread);
  const app = startAppInstall(id, () => true);
  const result = app.run();
  await vi.waitFor(() => expect(sendTurn).toHaveBeenCalledOnce());
  const instructions = sendTurn.mock.calls[0]![2].records[0].payload.instructions;
  const summary = editors.find((entry) => entry.id === id)?.summary;
  expect(summary).toBeTruthy();
  expect(instructions).toContain("App purpose: " + JSON.stringify(summary));
  expect(instructions).toContain(mod);
  expect(instructions).toContain("offer to install");
  expect(instructions).toContain("without a request");
  expect(instructions).not.toContain("or claim direct control");
  expect(instructions).toContain("Never offer source edits");
  expect(instructions).not.toContain("adding a control");
  end(thread.threadId, "interrupted");
  expect(await result).toBe(false);
  expect(sendTurn).toHaveBeenCalledOnce();
});

it.each([
  ["code-server", "Route comments", "Turn a // @Claude", "Ask about selected code"],
  ["stackedit", "Paste table", "Paste a range of spreadsheet cells", "Check anchors"],
] as const)(
  "offers one named listed mod, never a choice or new feature, after a %s install",
  async (id, name, mod, second) => {
    using _agent = setupAgent();
    const thread = nextThread();
    createThread.mockResolvedValueOnce(thread);
    const app = startAppInstall(id, () => true);
    const result = app.run();
    await vi.waitFor(() => expect(sendTurn).toHaveBeenCalledOnce());
    const instructions = sendTurn.mock.calls[0]![2].records[0].payload.instructions;
    expect(instructions).toContain("one concrete thing to try");
    expect(instructions).toContain("offer to install exactly one, by its exact name");
    expect(instructions).toContain("never offer a choice between mods");
    expect(instructions).toContain("Never promise a new feature, control or command");
    expect(instructions).toContain("Never offer source edits");
    expect(instructions).toContain(JSON.stringify(name));
    expect(instructions).toContain(mod);
    expect(instructions).not.toContain(second);
    expect(instructions).not.toContain("make the change for them");
    expect(instructions).not.toContain("adding a control");
    end(thread.threadId, "interrupted");
    expect(await result).toBe(false);
  },
);

it("offers image work and a specific app change for an editable Squoosh install in one turn", async () => {
  using _agent = setupAgent();
  const thread = nextThread();
  createThread.mockResolvedValueOnce(thread);
  const app = startAppInstall("squoosh", () => true);
  const result = app.run(async () => ({
    status: "superseded",
    detail: "Squoosh",
    installed: true,
  }));
  await vi.waitFor(() => expect(sendTurn).toHaveBeenCalledOnce());
  const instructions = sendTurn.mock.calls[0]![2].records[0].payload.instructions;
  expect(instructions).toContain("Compress images and compare quality side by side");
  expect(instructions).toContain("one concrete thing to try");
  expect(instructions).toContain("make the change for them");
  expect(instructions).toContain("how the app works");
  expect(instructions).toContain("adding a control");
  expect(instructions).not.toContain("Never offer source edits");
  expect(await acquireFromChat(thread, "squoosh", "get", () => false)).toMatchObject({
    installed: true,
  });
  end(thread.threadId);
  expect(await result).toBe(true);
  app.finish("installed");
  expect(sendTurn).toHaveBeenCalledOnce();
});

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
  const instructions = sendTurn.mock.calls[0]![2].records[0].payload.instructions;
  expect(instructions).toContain("Briefly tell the user");
  expect(instructions).toContain("More selections are queued");
  expect(instructions).not.toContain("say what you installed by name");
  expect((await acquireFromChat(thread, "opendaw", "get", () => false)).status).toBe("failed");
  end(thread.threadId);
  await result;
  app.finish("unverified");
  cancelled.cancel();
  await using screen = await render(<Timeline thread={thread} />);
  expect(screen.container.textContent).not.toMatch(/Markers|Use app|Retry|Not verified/);
  mod.finish("installed");
  await screen.rerender(<Timeline thread={thread} />);
  expect(screen.container.textContent).not.toMatch(/Installed|Use app|Edit app|Not verified/);
  expect(sendTurn).toHaveBeenCalledOnce();
  expect(resume).toHaveBeenCalledOnce();
});

it.each([true, false])(
  "keeps the next mod queued across Stop without releasing a held user message (%s)",
  async (held) => {
    using _agent = setupAgent();
    const thread = nextThread();
    createThread.mockResolvedValueOnce(thread);
    const first = startAppInstall("excalidraw", () => true, { modId: "a" });
    const next = startAppInstall("excalidraw", () => true, { modId: "b" });
    const a = first.run();
    const b = next.run();
    await vi.waitFor(() => expect(sendTurn).toHaveBeenCalledOnce());
    const detail = controls.get(thread.threadId)!;
    const stopped = {
      id: "a",
      userMessageId: sendTurn.mock.calls[0]![3].messageId,
      status: "interrupted",
    };
    const user = { id: "user", userMessageId: "question", status: "queued", queueHeld: true };
    const subscriptions = vi.spyOn(appAtomRegistry, "subscribe");
    appAtomRegistry.set(detail, {
      projection: { turnItems: [], runs: held ? [stopped, user] : [stopped] },
    });
    expect(await a).toBe(false);
    expect(first.signal.aborted).toBe(true);
    expect(next.signal.aborted).toBe(false);
    if (held) {
      await vi.waitFor(() =>
        expect(subscriptions.mock.calls.some(([atom]) => atom === detail)).toBe(true),
      );
      expect(sendTurn).toHaveBeenCalledOnce();
      expect(claimInstallMod(thread, "excalidraw", "b")).toBe(false);
      appAtomRegistry.set(detail, {
        projection: {
          turnItems: [],
          runs: [stopped, { ...user, status: "completed", queueHeld: false }],
        },
      });
    }
    await vi.waitFor(() => expect(sendTurn).toHaveBeenCalledTimes(2));
    expect(claimInstallMod(thread, "excalidraw", "b")).toBe(true);
    end(thread.threadId);
    expect(await b).toBe(true);
    next.finish("installed");
    const shell = Atom.make({ source: { activeRunId: "user" } });
    vi.spyOn(environmentThreadShells, "quietThreadShellAtom").mockReturnValue(shell as never);
    appAtomRegistry.set(detail, {
      projection: { turnItems: [], runs: [{ ...user, status: "running", queueHeld: false }] },
    });
    expect(isInstallThread(thread)).toBe(false);
    expect(claimInstallMod(thread, "excalidraw", "b")).toBe(false);
    expect(createThread).toHaveBeenCalledOnce();
  },
);

it.each(["current", "sibling", "app"])(
  "keeps the selected route and focus during a background Get (%s)",
  async (kind) => {
    using _agent = setupAgent();
    await using screen = await render(<input aria-label="Search mods" />);
    const thread = nextThread();
    const key = scopedThreadKey(thread);
    const original = kind === "current" ? key : "local:original";
    threadSelection.current = original;
    createThread.mockResolvedValueOnce(thread);
    const search = screen.getByRole("textbox", { name: "Search mods" });
    await search.fill("Keep this search");
    const route = screen.router!.state.location;
    const mod = startAppInstall("squoosh", () => true, {
      router: screen.router,
      fromEditor: kind !== "app",
      ...(kind !== "app" && { modId: "crop" }),
    });
    try {
      expect(await mod.thread).toEqual(thread);
      expect(openModChat).not.toHaveBeenCalled();
      expect(threadSelection.current).toBe(original);
      expect(screen.router!.state.location).toBe(route);
      await expect.element(search).toHaveFocus();
      await expect.element(search).toHaveValue("Keep this search");
    } finally {
      mod.cancel();
    }
  },
);

it("freezes adjacent same-app Gets at dispatch and claims their exact targets once", async () => {
  using _agent = setupAgent();
  const thread = nextThread();
  const opening = Promise.withResolvers<typeof thread>();
  createThread.mockReturnValueOnce(opening.promise);
  const pick = (id: string) =>
    startAppInstall("squoosh", () => true, { modId: id, name: id, batchable: true });
  const selections = [pick("crop"), pick("background"), pick("size")];
  const done = selections.map((entry) => entry.run());
  opening.resolve(thread);
  try {
    await vi.waitFor(() => expect(sendTurn).toHaveBeenCalledOnce());
    const targets = ["crop", "background", "size"];
    const instructions = sendTurn.mock.calls[0]![2].records[0].payload.instructions;
    expect(instructions).toContain("one invitation for the whole group");
    expect(instructions).toContain("only if all selections are verified");
    expect(sendTurn.mock.calls[0]![2].records[0].payload.instructions).toContain(
      JSON.stringify({ app: "squoosh", mods: targets }),
    );
    expect(sendTurn.mock.calls[0]![2].records[0].payload.instructions).not.toContain(
      "More selections are queued",
    );
    expect(claimInstallMod(thread, "squoosh", ["crop", "size"])).toBe(false);
    expect(claimInstallMod(thread, "squoosh", ["crop", "crop", "size"])).toBe(false);
    expect(claimInstallMod(thread, "squoosh", ["crop", "background", "other"])).toBe(false);
    expect(claimInstallMod(thread, "other", targets)).toBe(false);
    expect(claimInstallMod(thread, "squoosh", targets)).toBe(true);
    expect(claimInstallMod(thread, "squoosh", targets)).toBe(false);
    end(thread.threadId);
    expect(await Promise.all(done)).toEqual([true, true, true]);
    selections[0]!.finish("installed");
    selections[1]!.finish("unverified");
    selections[2]!.finish("reload");
    expect(sessionForThread(thread)?.snapshot?.items.map((item) => item.state)).toEqual([
      "installed",
      "unverified",
      "reload",
    ]);
  } finally {
    for (const entry of selections) entry.cancel();
  }
});

it("shows each saved mod only on the latest shared turn after a missed tool call", async () => {
  using _agent = setupAgent();
  const thread = nextThread();
  createThread.mockResolvedValueOnce(thread);
  await using screen = await render(<Timeline thread={thread} />);
  const mods = ["crop", "background", "size"];
  const abort = mods.map(() => new AbortController());
  const installs = mods.map((id, index) =>
    runModInstall("squoosh", id, id, screen.router!, async () => "reload", {
      sourceMod: true,
      batchable: true,
      signal: abort[index]!.signal,
    }),
  );
  try {
    await vi.waitFor(() => expect(sendTurn).toHaveBeenCalledOnce());
    abort[1]!.abort();
    end(thread.threadId);
    await vi.waitFor(() => expect(sendTurn).toHaveBeenCalledTimes(2));
    const first = sendTurn.mock.calls[0]![3].messageId;
    const latest = sendTurn.mock.calls[1]![3].messageId;
    appAtomRegistry.set(controls.get(thread.threadId)!, {
      projection: {
        turnItems: [],
        runs: [
          { id: "old", status: "running", userMessageId: first },
          { id: "current", status: "running", userMessageId: latest },
        ],
      },
    });
    expect(await matchesInstallRun(thread, "old")).toBe(false);
    expect(await matchesInstallRun(thread, "current")).toBe(true);
    await claimModTool(thread, {
      operation: "appControl",
      action: "installMod",
      app: "squoosh",
      mods,
    });
    end(thread.threadId);
    expect(await Promise.all(installs)).toEqual([true, false, true]);
    const current = screen.getByTestId(latest);
    await expect.element(current.getByRole("button", { name: "Use app" })).toHaveLength(2);
    expect(current.element().textContent).toContain("Saved version · crop");
    expect(current.element().textContent).toContain("Saved version · size");
    expect(current.element().textContent).not.toContain("background");
    expect(screen.getByTestId(first).element().textContent).toBe("");
    expect(sessionForThread(thread)?.snapshot?.items.map((member) => member.messageIds)).toEqual([
      [first, latest],
      [first],
      [first, latest],
    ]);
  } finally {
    for (const controller of abort) controller.abort();
    await Promise.all(installs);
  }
});

it("cancels one member after dispatch without invalidating surviving selections or a later retry", async () => {
  using _agent = setupAgent();
  const thread = nextThread();
  createThread.mockResolvedValueOnce(thread);
  const pick = (modId: string) =>
    startAppInstall("squoosh", () => true, { modId, batchable: true });
  const a = pick("a");
  const b = pick("b");
  const first = a.run();
  const next = b.run();
  await vi.waitFor(() => expect(sendTurn).toHaveBeenCalledOnce());
  a.cancel();
  const retry = pick("a");
  const again = retry.run();
  try {
    expect(claimInstallMod(thread, "squoosh", ["a", "b"])).toBe(true);
    expect(claimInstallMod(thread, "squoosh", "a")).toBe(false);
    expect(b.signal.aborted).toBe(false);
    end(thread.threadId);
    expect(await first).toBe(false);
    expect(await next).toBe(true);
    b.finish("installed");
    await vi.waitFor(() => expect(sendTurn).toHaveBeenCalledTimes(2));
    expect(claimInstallMod(thread, "squoosh", ["a", "b"])).toBe(false);
    expect(claimInstallMod(thread, "squoosh", "a")).toBe(true);
    end(thread.threadId);
    expect(await again).toBe(true);
    retry.finish("installed");
  } finally {
    b.cancel();
    retry.cancel();
  }
});

it("submits native Gets in click order while the prior turn is still running", async () => {
  using _agent = setupAgent();
  const thread = nextThread();
  createThread.mockResolvedValueOnce(thread);
  const pick = (modId: string) =>
    startAppInstall("squoosh", () => true, { modId, nativeMod: true });
  const first = pick("crop");
  const a = first.run();
  await vi.waitFor(() => expect(sendTurn).toHaveBeenCalledOnce());
  const detail = controls.get(thread.threadId)!;
  const crop = {
    id: "crop",
    userMessageId: sendTurn.mock.calls[0]![3].messageId,
    status: "running",
  };
  appAtomRegistry.set(detail, { projection: { turnItems: [], runs: [crop] } });
  const second = pick("background");
  const b = second.run();
  try {
    await vi.waitFor(() => expect(sendTurn).toHaveBeenCalledTimes(2));
    const background = {
      id: "background",
      userMessageId: sendTurn.mock.calls[1]![3].messageId,
      status: "queued",
    };
    const question = { id: "question", userMessageId: "typed", status: "queued" };
    appAtomRegistry.set(detail, {
      projection: { turnItems: [], runs: [crop, background, question] },
    });
    expect(await matchesInstallRun(thread, "crop")).toBe(true);
    expect(await matchesInstallRun(thread, "background")).toBe(false);
    expect(claimInstallMod(thread, "squoosh", "background")).toBe(false);
    expect(claimInstallMod(thread, "squoosh", "crop")).toBe(true);
    appAtomRegistry.set(detail, {
      projection: {
        turnItems: [],
        runs: [{ ...crop, status: "completed" }, { ...background, status: "running" }, question],
      },
    });
    expect(await a).toBe(true);
    first.finish("installed");
    expect(claimInstallMod(thread, "squoosh", "crop")).toBe(false);
    expect(claimInstallMod(thread, "squoosh", "background")).toBe(true);
    end(thread.threadId);
    expect(await b).toBe(true);
    second.finish("installed");
  } finally {
    first.cancel();
    second.cancel();
  }
});

it.each(["optimistic", "projected"])(
  "separates waiting selections across a %s user message",
  async (kind) => {
    using _agent = setupAgent();
    const thread = nextThread();
    createThread.mockResolvedValueOnce(thread);
    const pick = (modId: string) =>
      startAppInstall("squoosh", () => true, { modId, batchable: true });
    const a = pick("a");
    const first = a.run();
    await vi.waitFor(() => expect(sendTurn).toHaveBeenCalledOnce());
    const b = pick("b");
    const second = b.run();
    const detail = controls.get(thread.threadId)!;
    const running = {
      id: "a",
      userMessageId: sendTurn.mock.calls[0]![3].messageId,
      status: "running",
    };
    const typed = { id: "typed", userMessageId: "typed", status: "queued" };
    if (kind === "optimistic") closePendingModBatch(scopedThreadKey(thread));
    else appAtomRegistry.set(detail, { projection: { turnItems: [], runs: [running, typed] } });
    const c = pick("c");
    const third = c.run();
    try {
      for (const [index, [entry, pending, id]] of (
        [
          [a, first, "a"],
          [b, second, "b"],
          [c, third, "c"],
        ] as const
      ).entries()) {
        await vi.waitFor(() => expect(sendTurn).toHaveBeenCalledTimes(index + 1));
        expect(claimInstallMod(thread, "squoosh", id)).toBe(true);
        end(thread.threadId);
        expect(await pending).toBe(true);
        entry.finish("installed");
      }
    } finally {
      for (const handle of [a, b, c]) handle.cancel();
    }
  },
);

it("waits for every grouped source receipt before sending a native selection", async () => {
  using _agent = setupAgent();
  const thread = nextThread();
  createThread.mockResolvedValueOnce(thread);
  const pick = (modId: string) =>
    startAppInstall("squoosh", () => true, { modId, sourceMod: true, batchable: true });
  const a = pick("a");
  const b = pick("b");
  const first = a.run();
  const second = b.run();
  await vi.waitFor(() => expect(sendTurn).toHaveBeenCalledOnce());
  const c = startAppInstall("squoosh", () => true, { modId: "c", nativeMod: true });
  const third = c.run();
  try {
    expect(claimInstallMod(thread, "squoosh", ["a", "b"])).toBe(true);
    end(thread.threadId);
    expect(await Promise.all([first, second])).toEqual([true, true]);
    b.finish("installed");
    await new Promise<void>((resolve) => queueMicrotask(resolve));
    expect(sendTurn).toHaveBeenCalledOnce();
    a.finish("unverified");
    await vi.waitFor(() => expect(sendTurn).toHaveBeenCalledTimes(2));
    end(thread.threadId, "interrupted");
    expect(await third).toBe(false);
  } finally {
    for (const entry of [a, b, c]) entry.cancel();
  }
});

it("keeps a held native mod unclaimable across Stop and a resumed ordinary turn", async () => {
  using _agent = setupAgent();
  const thread = nextThread();
  createThread.mockResolvedValueOnce(thread);
  const pick = (modId: string) =>
    startAppInstall("squoosh", () => true, { modId, nativeMod: true });
  const a = pick("a");
  const first = a.run();
  const b = pick("b");
  const second = b.run();
  try {
    await vi.waitFor(() => expect(sendTurn).toHaveBeenCalledTimes(2));
    const detail = controls.get(thread.threadId)!;
    const stopped = {
      id: "a",
      userMessageId: sendTurn.mock.calls[0]![3].messageId,
      status: "interrupted",
    };
    const user = { id: "user", userMessageId: "typed", status: "queued", queueHeld: true };
    const held = {
      id: "b",
      userMessageId: sendTurn.mock.calls[1]![3].messageId,
      status: "queued",
      queueHeld: true,
    };
    appAtomRegistry.set(detail, { projection: { turnItems: [], runs: [stopped, user, held] } });
    expect(await first).toBe(false);
    expect(b.signal.aborted).toBe(false);
    expect(claimInstallMod(thread, "squoosh", "b")).toBe(false);
    const shell = Atom.make({ source: { activeRunId: "user" } });
    vi.spyOn(environmentThreadShells, "quietThreadShellAtom").mockReturnValue(shell as never);
    appAtomRegistry.set(detail, {
      projection: {
        turnItems: [],
        runs: [
          stopped,
          { ...user, status: "running", queueHeld: false },
          { ...held, queueHeld: false },
        ],
      },
    });
    expect(isInstallThread(thread)).toBe(false);
    expect(claimInstallMod(thread, "squoosh", "b")).toBe(false);
    appAtomRegistry.set(shell, { source: { activeRunId: "b" } });
    appAtomRegistry.set(detail, {
      projection: {
        turnItems: [],
        runs: [
          stopped,
          { ...user, status: "completed", queueHeld: false },
          { ...held, queueHeld: false, status: "running" },
        ],
      },
    });
    expect(await matchesInstallRun(thread, "a")).toBe(false);
    expect(await matchesInstallRun(thread, "b")).toBe(true);
    expect(claimInstallMod(thread, "squoosh", "a")).toBe(false);
    expect(claimInstallMod(thread, "squoosh", "b")).toBe(true);
    end(thread.threadId);
    expect(await second).toBe(true);
    b.finish("installed");
  } finally {
    a.cancel();
    b.cancel();
  }
});

it("finds the exact pending workspace chat during setup and keeps its launch identity", async () => {
  using _agent = setupAgent();
  const workspace = resolveWorkspaceApps(DESKTOP_WORKSPACES, DESKTOP_ORIGIN_ALLOWLIST).entries.find(
    (entry) => entry.catalogId === "calendar-2",
  )!;
  const ref = nextThread();
  const create = Promise.withResolvers<typeof ref>();
  createThread.mockReturnValueOnce(create.promise);
  const app = startAppInstall("calendar-2", () => false, { workspace, fromEditor: false });
  try {
    const lookup = resolveAppInstallThread("calendar-2");
    expect(await resolveAppInstallThread("mail-2")).toBeNull();
    create.resolve(ref);
    expect(await lookup).toEqual(ref);
    app.finish("installed");
    expect(await resolveAppInstallThread("calendar-2")).toBeNull();
    const key = scopedThreadKey(ref);
    expect(readThreadLayout(key)?.active).toBe("workspace:" + shellAppKey(workspace));
    expect(readAppLaunch(key)).toMatchObject({
      workspace: { workspaceId: workspace.workspaceId, appId: workspace.appId },
    });
    expect(readAppLaunch(key)).not.toHaveProperty("workspace.url");
  } finally {
    create.resolve(ref);
    app.cancel();
  }
});

it("does not follow a cancelled install while its chat is being created", async () => {
  using _agent = setupAgent();
  const ref = nextThread();
  const create = Promise.withResolvers<typeof ref>();
  createThread.mockReturnValueOnce(create.promise);
  const app = startAppInstall("ghostty", () => false, { fromEditor: false });
  const lookup = resolveAppInstallThread("ghostty");
  app.cancel();
  create.resolve(ref);
  expect(await lookup).toBeNull();
  expect(openModChat).not.toHaveBeenCalled();
});

it.each(["absent", "closed", "empty", "other"])(
  "records a background Ghostty install without opening a guest or restoring a closed tab (%s)",
  async (layout) => {
    using _agent = setupAgent();
    const thread = nextThread();
    const key = scopedThreadKey(thread);
    const original = threadSelection.current;
    threadSelection.current = "local:other";
    createThread.mockResolvedValueOnce(thread);
    const app = startAppInstall("ghostty", () => false);
    try {
      expect(await app.thread).toEqual(thread);
      if (layout !== "absent") {
        const active = layout === "empty" ? null : "editor:figcraft";
        rememberThreadLayout(key, { active, tabs: active ? [active] : [], chat: true });
        if (layout === "closed") markChatTabClosed(key);
      }
      const before = readThreadLayout(key);
      app.finish("installed");
      if (layout === "absent") {
        expect(readThreadLayout(key)).toMatchObject({
          active: "editor:ghostty",
          tabs: ["editor:ghostty"],
          chat: true,
        });
      } else expect(readThreadLayout(key)).toEqual(before);
      expect(threadSelection.current).toBe("local:other");
      expect(useLauncherThreads.getState().has(key)).toBe(false);
      expect(openModChat).not.toHaveBeenCalled();
    } finally {
      app.cancel();
      threadSelection.current = original;
    }
  },
);

it("queues Zed Store Gets behind one connection and never launches the app or steals focus", async () => {
  using _agent = setupAgent();
  const thread = nextThread();
  const opening = Promise.withResolvers<typeof thread>();
  createThread.mockReturnValueOnce(opening.promise);
  connected = false;
  const writes: string[] = [];
  const ids = ["cursor-mode", "compare-syntax", "open-workspace"];
  let installed = false;
  source.mockImplementation(async ({ action, slug }) => {
    if (action === "nativeExternalInstall") installed = true;
    if (action === "nativeExternalSetMod") writes.push(slug);
    return {
      nativeExternal: {
        id: "zed",
        supported: true,
        installed,
        version: "1.33.0",
        mods: ids.map((id) => ({ id, name: id, summary: id, enabled: writes.includes(id) })),
      },
    };
  });
  const view = (
    <GTProvider translations={{ en: {} }} locale="en">
      <TooltipProvider>
        <main>
          <input aria-label="Store search" defaultValue="Zed" />
          <NativeExternalDetailMods appId="zed" appName="Zed" />
        </main>
      </TooltipProvider>
    </GTProvider>
  );
  await using screen = await render(view);
  const click = (name: string) => screen.getByRole("button", { name, exact: true }).click();
  const route = screen.router!.state.location;
  const owner = "local:zed-original";
  const key = scopedThreadKey(thread);
  const prior = useChatSidebarTabs.getState();
  addChatSidebarTab(owner, key);
  expect(readSideChatKeys().has(key)).toBe(true);
  try {
    await click("Get Cursor mode");
    const progress = resolveModInstallThread("zed");
    const explicitOpen = resolveAppInstallThread("zed");
    const picker = readConnectAi();
    expect(picker).toBeTruthy();
    await click("Get Compare syntax");
    await click("Get Open workspace");
    await click("Cancel Compare syntax");
    expect(readConnectAi()).toBe(picker);
    expect(createThread).not.toHaveBeenCalled();
    expect(sendTurn).not.toHaveBeenCalled();
    expect(installed).toBe(false);
    connected = true;
    completeConnectAi("chatgpt", model, picker);
    await vi.waitFor(() => expect(createThread).toHaveBeenCalledOnce());
    const search = screen.getByRole("textbox", { name: "Store search" });
    (search.element() as HTMLElement).focus();
    opening.resolve(thread);
    expect(await progress).toEqual(thread);
    expect(await explicitOpen).toEqual(thread);
    for (const [index, id] of ["cursor-mode", "open-workspace"].entries()) {
      await vi.waitFor(() => expect(sendTurn.mock.calls.length).toBeGreaterThan(index));
      expect(await resolveAppInstallThread("zed")).toEqual(thread);
      const [ref, , , options] = sendTurn.mock.calls[index]!;
      expect(ref).toEqual(thread);
      const run = { id, userMessageId: options.messageId, status: "running" };
      const detail = controls.get(thread.threadId)!;
      appAtomRegistry.set(detail, { projection: { turnItems: [], runs: [run] } });
      const claim = (target: string) =>
        claimModTool(thread, {
          operation: "appControl",
          action: "installMod",
          app: "zed",
          mods: [target],
        });
      expect(await claim("compare-syntax")).toMatchObject({ status: "unavailable" });
      expect(await claim(id)).toMatchObject({ status: "ok" });
      appAtomRegistry.set(detail, {
        projection: { turnItems: [], runs: [{ ...run, status: "completed" }] },
      });
    }
    await expect.element(search).toHaveFocus();
    await expect.element(search).toHaveValue("Zed");
    expect(screen.router!.state.location).toBe(route);
    expect(readSideChatKeys().has(key)).toBe(false);
    expect(chatTabsFor(useChatSidebarTabs.getState().groups, owner)).toEqual([owner, key]);
    expect(openModChat).not.toHaveBeenCalled();
    expect(sendTurn).toHaveBeenCalledTimes(2);
    expect(writes).toEqual(["cursor-mode", "open-workspace"]);
    expect(source.mock.calls.filter(([r]) => r.action === "nativeExternalInstall")).toHaveLength(1);
    expect(source.mock.calls.some(([r]) => r.action === "nativeExternalLaunch")).toBe(false);
    await screen.rerender(<div />);
    await screen.rerender(view);
    await expect.element(screen.getByRole("button", { name: "Get Compare syntax" })).toBeEnabled();
    expect(await resolveAppInstallThread("zed")).toBeNull();
    expect(await resolveModInstallThread("zed")).toEqual(thread);
    expect(openModChat).not.toHaveBeenCalled();
  } finally {
    opening.resolve(thread);
    useChatSidebarTabs.setState(prior, true);
    closeConnectAi();
  }
});

it.each(["app", "mod", "missed twice", "declined", "stopped"])(
  "corrects an unclaimed Store selection once, preserving approval and Stop (%s)",
  async (scenario) => {
    using _agent = setupAgent();
    const thread = nextThread();
    createThread.mockResolvedValueOnce(thread);
    const mod = scenario === "mod";
    const tool = mod ? "app_install_mod" : "agent_native_app_get";
    const handle = startAppInstall(
      "opendaw",
      () => true,
      mod ? { modId: "notes", name: "Notes" } : {},
    );
    const resume = vi.fn().mockResolvedValue({ status: "superseded", detail: "openDAW" });
    const result = handle.run(mod ? undefined : resume);
    await vi.waitFor(() => expect(sendTurn).toHaveBeenCalledOnce());
    const payload = sendTurn.mock.calls[0]![2].records[0].payload;
    expect(payload.installTool).toBe(tool);
    expect(payload.instructions).toContain("After verified success");
    expect(payload.instructions).toContain("say what you installed by name");
    expect(payload.instructions).toContain(mod ? "how the new feature works" : "how the app works");
    expect(payload.instructions).toContain("ask what they’d like to change");
    expect(payload.instructions).toContain("make the change for them");
    expect(payload.instructions).toContain("adding a control");
    expect(payload.instructions).toContain("one concrete thing to try");
    expect(payload.instructions).toContain("never ask what’s next");
    const stopped = scenario === "stopped";
    end(
      thread.threadId,
      stopped ? "interrupted" : "completed",
      scenario === "declined"
        ? ["mcp__t3-code__agent_native_app_get"]
        : mod
          ? [{ type: "system_notice" }]
          : ["mcp__t3-code__agent_native_app_tools"],
    );
    if (stopped || scenario === "declined") {
      expect(await result).toBe(false);
      expect(sendTurn).toHaveBeenCalledOnce();
      expect(resume).not.toHaveBeenCalled();
      handle.cancel();
      return;
    }
    await vi.waitFor(() => expect(sendTurn).toHaveBeenCalledTimes(2));
    expect(resume).not.toHaveBeenCalled();
    const [ref, , context] = sendTurn.mock.calls[1]!;
    expect(ref).toEqual(thread);
    expect(context.records[0].payload.instructions).toContain(
      tool +
        " " +
        JSON.stringify(
          mod ? { app: "opendaw", mods: ["notes"] } : { app: "opendaw", action: "get" },
        ),
    );
    if (mod) {
      expect(claimInstallMod(thread, "opendaw", "other")).toBe(false);
      expect(claimInstallMod(thread, "opendaw", "notes")).toBe(true);
      expect(claimInstallMod(thread, "opendaw", "notes")).toBe(false);
    } else if (scenario === "app") {
      const claim = () => acquireFromChat(thread, "opendaw", "get", () => false);
      expect((await claim()).status).toBe("superseded");
      expect((await claim()).status).toBe("unavailable");
      expect(resume).toHaveBeenCalledOnce();
    }
    end(thread.threadId);
    const taken = await result;
    expect(taken).toBe(scenario !== "missed twice");
    expect(createThread).toHaveBeenCalledOnce();
    expect(sendTurn).toHaveBeenCalledTimes(2);
    handle.finish(taken ? "installed" : "unverified");
  },
);

it("reports each drawing mod's latest state when the batch finishes refreshing", async () => {
  using _agent = setupAgent();
  const app = editors.find((a) => a.id === "excalidraw")!;
  const thread = nextThread();
  source.mockResolvedValue({
    editionUrl: location.protocol + "//excalidraw.artcraft.invalid/",
    saved: true,
    version: "1",
  });
  await acquire(app, { action: "open", current: () => true, reportIssue: vi.fn() });
  const mods = ["excalidraw:first", "excalidraw:pending", "excalidraw:last"];
  const last = Promise.withResolvers<boolean>();
  const abort = new AbortController();
  createThread.mockResolvedValueOnce(thread);
  await using screen = await render(<Timeline thread={thread} />);
  const installs = mods.map((id, index) =>
    runModInstall(
      app.id,
      id,
      id,
      screen.router!,
      async () => (index === 2 ? last.promise : "reload"),
      {
        sourceMod: true,
        batchable: true,
        signal: abort.signal,
      },
    ),
  );
  try {
    await vi.waitFor(() => expect(sendTurn).toHaveBeenCalledOnce());
    noteModChanges(mods.map((id) => ({ appId: app.id, id })));
    const reply = claimModTool(thread, {
      operation: "appControl",
      action: "installMod",
      app: app.id,
      mods,
    });
    await vi.waitFor(() =>
      expect(sessionForThread(thread)?.active?.members?.map((item) => item.state)).toEqual([
        "reload",
        "reload",
        "installing",
      ]),
    );
    settleTabMods(app.id, new Set(["excalidraw:first", "excalidraw:last"]));
    last.resolve(true);
    const result = await reply;
    end(thread.threadId);
    expect(await Promise.all(installs)).toEqual([true, true, true]);
    expect(result?.message.split("\n")).toEqual([
      expect.stringMatching(/^excalidraw:first: .*installed and verified/),
      expect.stringMatching(/^excalidraw:pending: .*not confirmed/),
      expect.stringMatching(/^excalidraw:last: .*installed and verified/),
    ]);
  } finally {
    last.resolve(false);
    abort.abort();
    closeEditor(app.id);
    await removeEditor(app);
    source.mockReset();
  }
});

it("drops the drawing's Reopen card only when its own pending change clears", async () => {
  using _agent = setupAgent();
  const app = editors.find((a) => a.id === "excalidraw")!;
  const modId = "excalidraw:palette";
  const thread = nextThread();
  source.mockResolvedValue({
    editionUrl: location.protocol + "//excalidraw.artcraft.invalid/",
    saved: true,
    version: "1",
  });
  await acquire(app, { action: "open", current: () => true, reportIssue: vi.fn() });
  try {
    expect(liveTab(app.id)).toBeDefined();
    createThread.mockResolvedValueOnce(thread);
    const handle = startAppInstall(app.id, () => true, { modId, sourceMod: true, name: "Palette" });
    const run = handle.run();
    await vi.waitFor(() => expect(sendTurn).toHaveBeenCalledOnce());
    const [, , context, options] = sendTurn.mock.calls[0]!;
    expect(claimInstallMod(thread, app.id, modId)).toBe(true);
    end(thread.threadId);
    await run;
    noteModChanges([
      { appId: app.id, id: modId },
      { appId: app.id, id: "other" },
    ]);
    handle.finish("reload");
    await using screen = await render(
      <GTProvider translations={{ en: {} }} locale="en">
        <InstallTurnStatus
          thread={thread}
          message={{ id: options.messageId, role: "user", runId: "run", context }}
        />
      </GTProvider>,
    );
    const card = screen.getByText(/Changes saved. Reopen Excalidraw/);
    await expect.element(card).toBeVisible();
    settleTabMods(app.id, new Set(["unrelated"]));
    await expect.element(card).toBeVisible();
    settleTabMods(app.id, new Set([modId]));
    await expect.element(card).not.toBeInTheDocument();
    expect(liveTab(app.id)?.pendingMods).toEqual(new Set(["other"]));
  } finally {
    closeEditor(app.id);
    await removeEditor(app);
    source.mockReset();
  }
});

it("keeps ordinary and past install turns free of install cards after a cold return", async () => {
  using _agent = setupAgent();
  const thread = nextThread();
  const context = { version: 1, records: [modContext("Notes", "Install it.", "opendaw")] };
  await using screen = await render(
    <GTProvider translations={{ en: {} }} locale="en">
      <TooltipProvider>
        <InstallTurnStatus
          thread={thread}
          message={{ id: "old", role: "user", runId: "run", context }}
        />
        <InstallTurnStatus thread={thread} message={{ id: "plain", role: "user", runId: "run" }} />
      </TooltipProvider>
    </GTProvider>,
  );
  expect(screen.container.querySelector("[role=status]")).toBeNull();
});

it("installs VS Code (OSS) from My Apps without a provider, stays in place with View progress when connected, and opens directly without a folder picker", async () => {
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
    // A verified host install needs no account.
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
    await vi.waitFor(() => expect(isAppInstalled("code-server")).toBe(true));
    expect(readConnectAi()).toBeNull();
    expect(source).toHaveBeenCalledWith({ action: "open", id: "code-server" });
    expect(createThread).not.toHaveBeenCalled();
    closeEditor("code-server");
    await removeEditor(codeServer);
    source.mockClear();
    connected = true;
    await expect.element(getButton).toBeEnabled();

    // Connected AI: My Apps search -> Get stays in place, exposes View progress, and waits for agent_native_app_get.
    const thread = nextThread();
    createThread.mockResolvedValueOnce(thread);
    await getButton.click();
    await vi.waitFor(() => expect(sendTurn).toHaveBeenCalledOnce());
    expect(createThread).toHaveBeenCalledExactlyOnceWith(
      "Install VS Code (OSS)",
      null,
      expect.objectContaining({ environmentId: local, modelSelection: model }),
    );
    expect(openModChat).not.toHaveBeenCalled();
    const viewProgress = home.getByRole("button", { name: "View progress", exact: true }).first();
    await expect.element(viewProgress).toBeVisible();
    await viewProgress.click();
    await vi.waitFor(() =>
      expect(openModChat).toHaveBeenCalledExactlyOnceWith(home.router, thread),
    );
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
    expect(openModChat).not.toHaveBeenCalled();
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

it("resumes one requested AI repair for the chosen app after Explore without AI, a chat switch, dismissal and reconnect", async () => {
  using _agent = setupAgent();
  connected = false;
  const target = editors.find((entry) => entry.id === "opendaw")!;
  const lookalike = { ...target, id: "opendaw-lookalike" };
  const previous = exploringWithoutAI();
  setExploringWithoutAI(true);
  const first = nextThread();
  const second = nextThread();
  createThread.mockResolvedValueOnce(first).mockResolvedValueOnce(second);
  const other = "local:other-chat";
  await using screen = await render(
    <GTProvider translations={{ en: {} }} locale="en">
      <TooltipProvider>
        <input aria-label="Store search" defaultValue="openDAW" />
        <Repair />
        <AppGet app={lookalike} actionLabel="Get" installed={false} busyAppId={null} />
        <AppGet app={target} actionLabel="Get" installed={false} busyAppId={null} />
      </TooltipProvider>
    </GTProvider>,
  );
  const router = screen.router!;
  const buttons = screen.getByRole("button", { name: "Get openDAW", exact: true });
  const search = screen.getByRole("textbox", { name: "Store search" });
  try {
    source.mockRejectedValueOnce(new Error("Build failed"));
    await buttons.nth(1).click();
    await screen.getByRole("button", { name: "Fix with AI" }).click();
    expect(source).toHaveBeenCalledWith(
      expect.objectContaining({ action: "editorInstall", id: "opendaw" }),
    );
    source.mockClear();
    const picker = readConnectAi()!;
    expect(picker.context).toBe("Connect AI to finish installing openDAW");
    expect(createThread).not.toHaveBeenCalled();
    expect(exploringWithoutAI()).toBe(true);

    await router.navigate({ href: "/local/other-chat" });
    threadSelection.current = other;
    (search.element() as HTMLElement).focus();
    expect(readConnectAi()).toBe(picker);
    connected = true;
    completeConnectAi("chatgpt", model, picker);
    await vi.waitFor(() => expect(sendTurn).toHaveBeenCalledOnce());
    expect(createThread).toHaveBeenCalledOnce();
    expect(sendTurn.mock.calls[0]![2].records[0].payload.instructions).toContain(
      "agent_native_app_get " + JSON.stringify({ app: "opendaw", action: "get" }),
    );
    expect(exploringWithoutAI()).toBe(false);
    expect(await acquireFromChat(first, "opendaw-lookalike", "get", () => false)).toEqual({
      status: "unavailable",
    });
    source.mockResolvedValueOnce({ saved: true });
    expect(await acquireFromChat(first, "opendaw", "get", () => false)).toMatchObject({
      installed: true,
    });
    expect(await acquireFromChat(first, "opendaw", "get", () => false)).toEqual({
      status: "unavailable",
    });
    end(first.threadId);
    await expect.element(search).toHaveFocus();
    expect(threadSelection.current).toBe(other);
    expect(router.state.location.pathname).toBe("/local/other-chat");
    expect(openModChat).not.toHaveBeenCalled();
    expect(createThread).toHaveBeenCalledOnce();
    expect(sendTurn).toHaveBeenCalledOnce();
    expect(source).toHaveBeenCalledOnce();
    expect(source.mock.calls.some(([request]) => request.id === "opendaw-lookalike")).toBe(false);
    await expect.element(buttons.first()).toBeEnabled();

    source.mockResolvedValue({ apps: [] });
    await removeEditor(target);
    connected = false;
    source.mockRejectedValueOnce(new Error("Build failed"));
    await buttons.nth(1).click();
    await screen.getByRole("button", { name: "Fix with AI" }).click();
    expect(source).toHaveBeenCalledWith(
      expect.objectContaining({ action: "editorInstall", id: "opendaw" }),
    );
    source.mockClear();
    const retry = readConnectAi()!;
    expect(retry).toBeTruthy();
    expect(retry.id).not.toBe(picker.id);
    closeConnectAi();
    connected = true;
    completeConnectAi("chatgpt", model, retry);
    completeConnectAi("chatgpt", model, picker);
    expect(createThread).toHaveBeenCalledOnce();
    await expect.element(buttons.nth(1)).toBeEnabled();
    connected = false;
    source.mockRejectedValueOnce(new Error("Build failed"));
    await buttons.nth(1).click();
    await screen.getByRole("button", { name: "Fix with AI" }).click();
    expect(source).toHaveBeenCalledWith(
      expect.objectContaining({ action: "editorInstall", id: "opendaw" }),
    );
    source.mockClear();
    const fresh = readConnectAi()!;
    expect(fresh.id).not.toBe(retry.id);
    connected = true;
    completeConnectAi("chatgpt", model, fresh);
    await vi.waitFor(() => expect(sendTurn).toHaveBeenCalledTimes(2));
    expect(createThread).toHaveBeenCalledTimes(2);
    expect(sendTurn.mock.calls[1]![0]).toEqual(second);
    expect(threadSelection.current).toBe(other);
    expect(openModChat).not.toHaveBeenCalled();
    end(second.threadId, "interrupted");
  } finally {
    setExploringWithoutAI(previous);
  }
});
it.each(["no run", "running", "completed without a call"])(
  "isolated editor Get deadline and late tool (%s)",
  async (scenario) => {
    using _agent = setupAgent();
    using capture = captureInstalls();
    using _timers = fakeTimers();
    const app = editors.find((entry) => entry.id === "code-server")!;
    source.mockResolvedValue({ apps: [] });
    await removeEditor(app);
    source.mockClear();
    const thread = nextThread();
    createThread.mockResolvedValueOnce(thread);
    const install = startAppInstall(app.id, () => false);
    const request = acquire(app, { current: () => false, install });
    await vi.advanceTimersByTimeAsync(0);
    expect(sendTurn).toHaveBeenCalledOnce();
    if (scenario === "running") end(thread.threadId, "running");
    if (scenario === "completed without a call") {
      end(thread.threadId);
      await vi.advanceTimersByTimeAsync(0);
      expect(sendTurn).toHaveBeenCalledTimes(2);
      end(thread.threadId);
    }
    await vi.advanceTimersByTimeAsync(30 * 60_000);
    await request;
    expect(capture.events.map((e) => e.event)).toEqual([
      "desktop.app.install_started",
      "desktop.app.install_unverified",
    ]);
    const details = capture.events[1]?.properties;
    expect(details).toMatchObject({
      appId: "code-server",
      source: "store",
      installAttempts: "none",
    });
    if (scenario !== "completed without a call") {
      expect(details?.stage).toBe("agent_timeout");
      expect(details?.installRecovery).toBeUndefined();
    } else {
      expect(details?.installRecovery).toBe("tool_redirect");
      expect(details?.stage).toBeUndefined();
    }
    expect(await acquireFromChat(thread, app.id, "get", () => true)).toEqual({
      status: "unavailable",
    });
    expect(isAppInstalled(app.id)).toBe(false);
    expect(source).not.toHaveBeenCalledWith(
      expect.objectContaining({ action: "open", id: app.id }),
    );
  },
);

it("distinguishes a Get the installer never received from a failed verification", async () => {
  using _agent = setupAgent();
  const thread = nextThread();
  createThread.mockResolvedValueOnce(thread);
  await using screen = await render(<Timeline thread={thread} />);
  const { enqueueGet, getQueueSnapshot, getRow, observeGets } = await import("./reviewedGetQueue");
  const { modFailureMessage } = await import("./modJobs");
  const item = {
    id: "excalidraw:dark-unclaimed",
    appId: "excalidraw",
    name: "Fixed Dark Mode",
    description: "",
    phase: "idle" as const,
    canUndo: false,
    installed: false,
  };
  let latest: import("./useReviewedMods").ReviewedMod = item;
  const install = vi.fn(async () => {
    latest = { ...item, installed: true, phase: "installed" };
    observeGets({ busy: false, canRetry: false, items: [latest] });
  });
  setEditor(item.appId, true);
  using _close = { [Symbol.dispose]: () => setEditor(null) };
  source.mockResolvedValue({});
  const start = () =>
    enqueueGet({
      appId: item.appId,
      item,
      catalog: [item],
      router: screen.router!,
      host: {} as Parameters<typeof enqueueGet>[0]["host"],
      install,
      cancelNative: vi.fn(),
      refresh: async () => {},
      latest: () => latest,
    });
  const result = start();
  await vi.waitFor(() => expect(sendTurn).toHaveBeenCalledOnce());
  end(thread.threadId);
  await vi.waitFor(() => expect(sendTurn).toHaveBeenCalledTimes(2));
  end(thread.threadId);
  await result;
  expect(install).not.toHaveBeenCalled();
  const row = getRow(item, getQueueSnapshot());
  expect(row.phase).toBe("failed");
  expect(modFailureMessage(row.failure?.kind, row.error)).toBe(
    "The install stopped before any changes were applied.",
  );

  // Only the next explicit Get may issue a new request.
  const retry = start();
  await vi.waitFor(() => expect(sendTurn).toHaveBeenCalledTimes(3));
  const owner = sendTurn.mock.calls[2]![0];
  const reply = await claimModTool(owner, {
    operation: "appControl",
    action: "installMod",
    app: item.appId,
    mods: [item.id],
  });
  end(owner.threadId);
  await retry;
  expect(reply?.status).toBe("ok");
  expect(install).toHaveBeenCalledOnce();
  expect(getRow(latest, getQueueSnapshot()).installed).toBe(true);
});
