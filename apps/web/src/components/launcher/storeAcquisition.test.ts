import {
  LABS_ORIGIN,
  LABS_WORKSPACE_ID,
  encodeAppProfileId,
  type ShellAppEntry,
} from "@agent-native/shell/appProfile";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { type ScopedThreadRef } from "@t3tools/contracts/environment";
import { type TelemetryTrackInput } from "@t3tools/contracts/telemetry";
import { beforeEach, expect, it, vi } from "vite-plus/test";
import { configureDesktopAnalytics, setDesktopEventTransportForTest } from "~/lib/analytics";
import { closeConnectAi, completeConnectAi, readConnectAi } from "~/lib/connectAi";
import { acquireFromChat, startAppInstall } from "./installChat";
import {
  acquire,
  acquireById,
  acquireWorkspace,
  editors,
  isAppInstalled,
  openEditorMods,
  setWorkspaceInstalled,
  setEditor,
  t3App,
} from "./library";

const transport = vi.hoisted(() => {
  const store = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => store.set(key, value),
  });
  const source = vi.fn(async (_request: { action: string }) => ({ version: "1" }));
  vi.stubGlobal("launcherPackages", { source, t3Supported: true });
  return {
    source,
    skipped: false,
    connected: false,
    rememberThreadLayout: vi.fn(),
    createThread: vi.fn(),
    sendTurn: vi.fn(),
    openWorkspaceApp: vi.fn(),
    store,
  };
});
vi.mock(import("@agent-native/shell"), async (original) => ({
  ...(await original()),
  workspaceAppEntries: () => [app],
  openWorkspaceApp: transport.openWorkspaceApp,
}));
vi.mock("~/shortcuts/dispatcher", () => ({ dispatchMenuAction: vi.fn() }));
vi.mock("~/appChatStore", () => ({
  rememberAppLaunch: vi.fn(),
  readThreadLayout: vi.fn(),
  rememberThreadLayout: transport.rememberThreadLayout,
}));
vi.mock("./modJobGateway", () => ({ modJobGateway: transport }));
vi.mock("./modAppChat", () => ({ openModChat: vi.fn() }));
vi.mock("./sourceAgent", () => ({
  preferredAppChoice: () =>
    transport.connected ? { selection: { instanceId: "codex", model: "test" } } : undefined,
}));
vi.mock("~/lib/appLauncher", () => ({
  exploringWithoutAI: () => transport.skipped,
  setExploringWithoutAI: vi.fn(),
}));
vi.mock("~/state/environments", () => ({ readPrimaryEnvironmentId: () => "local" }));
vi.mock("~/rpc/atomRegistry", () => ({
  appAtomRegistry: {
    subscribe: () => () => {},
    get: () =>
      new Map([
        [
          "local",
          { settings: { providerInstances: {}, projectSettingsOverrides: {} }, providers: [] },
        ],
      ]),
  },
}));
vi.mock("~/state/server", () => ({ environmentServerConfigsAtom: "accounts" }));
vi.mock("~/state/threads", () => ({
  environmentThreadShells: { quietThreadShellAtom: () => "shell" },
  environmentThreadDetails: { quietThreadAtom: () => "detail" },
}));
vi.mock("~/state/waitForAtomValue", () => ({ waitForAtomValue: async () => true }));
vi.mock("./useLocalTab", () => ({ localTabPlaced: vi.fn() }));

const app: ShellAppEntry = {
  workspaceId: LABS_WORKSPACE_ID,
  workspaceName: "Labs",
  appId: "calendar",
  displayName: "Calendar",
  source: "workspace-app",
  capabilities: [],
  profileId: encodeAppProfileId(LABS_WORKSPACE_ID, "calendar"),
  catalogId: "calendar-2",
  url: LABS_ORIGIN + "/calendar-2",
};
const design = {
  ...app,
  appId: "design",
  displayName: "Design",
  catalogId: "design",
  url: LABS_ORIGIN + "/design",
  profileId: encodeAppProfileId(LABS_WORKSPACE_ID, "design"),
};
const profiles = () =>
  JSON.parse(transport.store.get("agent-native:launcher-library:v1") ?? "{}").installedProfiles ??
  [];
let next = 0;
beforeEach(() => {
  vi.clearAllMocks();
  setWorkspaceInstalled(app, false);
  transport.connected = false;
  transport.skipped = false;
  transport.createThread.mockResolvedValue({
    environmentId: EnvironmentId.make("local"),
    threadId: ThreadId.make("store-" + ++next),
  });
});
function reconnect() {
  const request = readConnectAi();
  expect(request).toBeTruthy();
  transport.connected = true;
  for (let i = 0; i < 2; i++)
    completeConnectAi(
      "chatgpt",
      { instanceId: ProviderInstanceId.make("codex"), model: "test" },
      request,
    );
}

it.each(["opened", "superseded", "failed"])(
  "counts a direct workspace Get once when %s",
  async (outcome) => {
    const events: TelemetryTrackInput[] = [];
    setDesktopEventTransportForTest(null);
    configureDesktopAnalytics({
      getPrimaryEnvironmentId: () => EnvironmentId.make("local"),
      send: (_, input) => {
        if (input.event.startsWith("desktop.app.install")) events.push(input);
      },
    });
    try {
      transport.openWorkspaceApp.mockResolvedValue(outcome !== "failed");
      expect((await acquireById("calendar", "get", () => outcome !== "superseded")).status).toBe(
        outcome,
      );
      await acquireById("calendar", "open");
      expect(events.map((input) => input.event)).toEqual([
        "desktop.app.install_started",
        outcome === "failed" ? "desktop.app.install_failed" : "desktop.app.installed",
      ]);
      for (const input of events)
        expect(input.properties).toMatchObject({ appId: "calendar-2", appKind: "workspace" });
      expect(events.some((input) => input.properties?.source === "store")).toBe(false);
      expect(JSON.stringify(events)).not.toContain(app.profileId);
    } finally {
      setDesktopEventTransportForTest(null);
    }
  },
);

it.each(["dismiss", "no tool", "claimed"])(
  "does not register a skipped workspace selection without a matching tool (%s)",
  async (mode) => {
    transport.skipped = true;
    transport.connected = false;
    const open = vi.fn();
    const request = startAppInstall("calendar-2", () => true, { name: "Calendar" });
    const statuses: string[] = [];
    transport.sendTurn.mockImplementation(async (ref: ScopedThreadRef) => {
      const get = async (id: string) =>
        statuses.push((await acquireFromChat(ref, id, "get", () => false)).status);
      await get("mail-2");
      if (mode === "claimed") {
        await get("calendar-2");
        await get("calendar-2");
      }
    });
    const job = acquireWorkspace(app, request, open);
    expect(transport.createThread).not.toHaveBeenCalled();
    expect(profiles()).toEqual([]);
    expect(readConnectAi()).toBeTruthy();
    if (mode === "dismiss") closeConnectAi();
    else reconnect();
    expect(await job).toBe(mode === "claimed");
    expect(transport.sendTurn).toHaveBeenCalledTimes(mode === "dismiss" ? 0 : 1);
    expect(statuses).toEqual(
      mode === "dismiss"
        ? []
        : mode === "claimed"
          ? ["unavailable", "superseded", "unavailable"]
          : ["unavailable"],
    );
    expect(profiles()).toEqual(mode === "claimed" ? [app.profileId] : []);
    expect(open).not.toHaveBeenCalled();
  },
);

it.each(["excalidraw", "t3", "dbeaver"])(
  "dismisses a disconnected %s request without preparing or registering the host",
  async (id) => {
    const target = editors.find((entry) => entry.id === id)!;
    const current = () => true;
    const job =
      id === "dbeaver"
        ? acquire(target, { current, install: startAppInstall(id, current) })
        : openEditorMods(target, "compose");
    await vi.waitFor(() => expect(readConnectAi()).toBeTruthy());
    closeConnectAi();
    await job;
    expect(transport.createThread).not.toHaveBeenCalled();
    expect(transport.sendTurn).not.toHaveBeenCalled();
    expect(transport.source).not.toHaveBeenCalled();
    expect(isAppInstalled(id)).toBe(false);
  },
);

it("runs T3 setup exactly once after reconnect and preserves a newer selection", async () => {
  const current = () => false;
  const install = startAppInstall("t3", current);
  const calls: string[] = [];
  transport.sendTurn.mockImplementation(async (ref: ScopedThreadRef) => {
    for (const id of ["other", "t3", "t3"])
      calls.push((await acquireFromChat(ref, id, "get", current)).status);
  });
  const job = acquire(t3App, { current, install });
  expect(transport.source).not.toHaveBeenCalled();
  expect(isAppInstalled("t3")).toBe(false);
  reconnect();
  await job;
  expect(calls).toEqual(["unavailable", "superseded", "unavailable"]);
  const setups = transport.source.mock.calls.filter(
    ([request]) => request.action !== "installRevision",
  );
  expect(setups).toHaveLength(1);
  expect(isAppInstalled("t3")).toBe(true);
  expect(transport.rememberThreadLayout).toHaveBeenCalledExactlyOnceWith(
    "local:" + (await install.thread)?.threadId,
    { active: "editor:t3", tabs: ["editor:t3"], chat: true },
  );
});

it("accepts a visible Design shell selection without requiring a local editor", async () => {
  transport.connected = true;
  const open = vi.fn(async () => true);
  const request = startAppInstall("design", () => true, { name: "Design" });
  const results: string[] = [];
  transport.sendTurn.mockImplementation(async (ref: ScopedThreadRef) => {
    const { threadSelection } = await import("~/launcherThreadTabs");
    threadSelection.current = "local:" + ref.threadId;
    // Restoring this thread's empty tab is part of Get, not a switch away.
    setEditor(null);
    results.push((await acquireFromChat(ref, "design", "get", () => true)).status);
    threadSelection.current = null;
  });
  try {
    expect(await acquireWorkspace(design, request, open)).toBe(true);
    expect(results).toEqual(["opened"]);
    expect(open).toHaveBeenCalledOnce();
    expect(profiles()).toEqual([design.profileId]);
  } finally {
    setWorkspaceInstalled(design, false);
  }
});

it("completes independent workspace installs even when navigation changes during presentation", async () => {
  transport.connected = true;
  transport.createThread.mockImplementation(async () => ({
    environmentId: EnvironmentId.make("local"),
    threadId: ThreadId.make("store-" + ++next),
  }));
  const first = Promise.withResolvers<boolean>();
  const waiting = vi.fn(() => first.promise);
  const second = vi.fn(async () => true);
  const results = new Map<string, unknown>();
  const { threadSelection } = await import("~/launcherThreadTabs");
  transport.sendTurn.mockImplementation(async (ref: ScopedThreadRef, _text, context) => {
    const id = context.records[0].payload.installAppId;
    threadSelection.current = "local:" + ref.threadId;
    setEditor(null);
    results.set(
      id,
      await acquireFromChat(
        ref,
        id,
        "get",
        () => threadSelection.current === "local:" + ref.threadId,
      ),
    );
  });
  try {
    const a = acquireWorkspace(
      app,
      startAppInstall("calendar-2", () => true),
      waiting,
    );
    await vi.waitFor(() => expect(waiting).toHaveBeenCalledOnce());
    const b = acquireWorkspace(
      design,
      startAppInstall("design", () => true),
      second,
    );
    expect(await b).toBe(true);
    first.resolve(true);
    expect(await a).toBe(true);
    expect(results.get("calendar-2")).toMatchObject({
      status: "superseded",
      installed: true,
      background: true,
    });
    expect(results.get("design")).toMatchObject({ status: "opened", installed: true });
    expect(profiles()).toEqual(expect.arrayContaining([app.profileId, design.profileId]));
    expect(second).toHaveBeenCalledOnce();
    expect(transport.sendTurn).toHaveBeenCalledTimes(2);
  } finally {
    first.resolve(false);
    threadSelection.current = null;
    setWorkspaceInstalled(design, false);
    setWorkspaceInstalled(app, false);
  }
});
