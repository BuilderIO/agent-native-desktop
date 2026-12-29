import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import { threadSelection, showThreadTab, useLauncherThreads } from "~/launcherThreadTabs";
import { trackAppRestart } from "./appRestarts";

const host = vi.hoisted(() => ({
  source: vi.fn(),
  productionBuild: vi.fn(),
  manage: vi.fn(),
  reviewed: { items: [] as Record<string, unknown>[] },
  remove: vi.fn(),
  native: null as Record<string, unknown> | null,
  setMod: vi.fn(),
  prepareEdit: vi.fn(),
  tabs: new Map<string, { url: string; loadingMods?: Set<string> }>(),
  painted: new Set<string>(),
  health: "unknown" as "up" | "down" | "unknown" | "throws",
  flags: [] as string[],
  toggle: vi.fn(),
  showListing: vi.fn(),
  visible: null as string | null,
  workspace: null as string | null,
  stage: undefined as { stage: string; startedAt: number } | undefined,
  localWeb: [] as { id: string; name: string; description: string; enabled: boolean }[],
  changeLocalWeb: vi.fn(),
  pending: vi.fn(),
  acquire: vi.fn(),
  remember: vi.fn(),
  installed: true,
}));

vi.mock("./installSession", () => ({
  isInstallThread: ({ threadId }: { threadId: string }) => threadId === "install",
}));
vi.mock("./manageApp", () => ({ manageApp: host.manage }));
vi.mock("./sourceClient", () => ({
  hasSource: true,
  source: async (request: { action: string; id?: string; slug?: string; enabled?: boolean }) => {
    if (request.action === "nativeExternalStatus") return { nativeExternal: host.native };
    if (request.action === "nativeExternalSetMod")
      return { nativeExternal: await host.setMod(request.id, request.slug, request.enabled) };
    if (request.action === "nativeExternalPrepareEdit") {
      const { status, workspace, prompt } = await host.prepareEdit(request.id);
      return { nativeExternal: status, workspace, prompt };
    }
    return host.source(request);
  },
  productionBuild: host.productionBuild,
  supportsProductionBuild: (id: string) => id === "figcraft",
}));
vi.mock("./editorFeatureRequest", () => ({
  sourceEditor: (id: string) => (id === "figcraft" || id === "t3" ? { id, name: id } : undefined),
}));
vi.mock("./getProgress", () => ({ readGetStage: () => host.stage }));
vi.mock("./library", () => ({
  editors: [
    { id: "figcraft", name: "FigCraft" },
    { id: "photocraft", name: "PhotoCraft" },
    { id: "t3", name: "T3" },
    { id: "ghostty", name: "Ghostty" },
    { id: "anarlog", name: "Anarlog" },
    { id: "meetily", name: "Meetily Community" },
    { id: "openwhispr", name: "OpenWhispr" },
    { id: "hex", name: "Hex" },
    { id: "handy", name: "Handy" },
    ...["zed", "dbeaver", "appflowy", "mailspring"].map((id) => ({ id, name: id })),
    { id: "zen", name: "Zen" },
    { id: "brave", name: "Brave" },
    { id: "plannotator", name: "Plannotator" },
  ],
  isNativeApp: (app: { id: string }) =>
    ["zed", "ghostty", "dbeaver", "appflowy", "mailspring"].includes(app.id),
  liveTab: (id: string) => host.tabs.get(id),
  framePainted: (id: string, url: string) => host.painted.has(id + " " + url),
  noteModChanges: host.pending,
  settleTabMods: vi.fn(),
  appModFlags: () => host.flags,
  isAppInstalled: () => host.installed,
  closeEditor: vi.fn(),
  acquireForMod: host.acquire,
  toggleMod: host.toggle,
  isLocalApp: (app: { localId?: string }) => !!app.localId,
  canPublishApp: (app: { saved: boolean; isPrivate: boolean }) => app.saved && !app.isPrivate,
  reviewAppListing: host.showListing,
  showModListing: host.showListing,
  visibleChatEditor: () => host.visible,
}));
vi.mock("./LocalWebMods", () => ({
  hasLocalWebMods: (id: string) => id === "plannotator",
}));
vi.mock("./localWebClient", () => ({
  setLocalWebMod: host.changeLocalWeb,
  localWebMods: () => Promise.resolve(host.localWeb),
  localWebHealth: () =>
    host.health === "throws" ? Promise.reject(new Error("ipc")) : Promise.resolve(host.health),
}));
vi.mock("./modJobs", () => ({
  modJobStore: { list: () => [] },
  modFailureMessage: (_kind: string | undefined, detail?: string) => detail ?? "failed",
}));
vi.mock("./runtimeMods", () => ({
  runtimeMods: {
    tabs: {
      id: "original-tabs",
      kind: "runtime-asset",
      defaultOn: false,
      inverted: true,
      supports: (id: string) => id === "figcraft",
    },
  },
  runtimeModEnabled: (mod: { id: string; inverted: boolean }, flags: readonly string[]) =>
    flags.includes(mod.id) !== mod.inverted,
}));
vi.mock("./sourceTurn", () => ({
  preparedSourceCheckout: () => host.workspace,
  latestSourceTurn: () => ({ messageId: "message:edit" }),
  rememberSourceDraft: host.remember,
}));
vi.mock("./useReviewedMods", () => ({
  isPending: (item: { phase: string; submitting?: boolean }) =>
    !!item.submitting || ["waiting", "preparing", "building"].includes(item.phase),
  reviewedModsForAgent: {
    read: () => Promise.resolve(host.reviewed),
    remove: host.remove,
  },
}));

const { appControl, launcherAppStateForSend, readLiveAppState } = await import("./liveAppState");

const editorStatus = (status: Record<string, unknown>) =>
  host.source.mockImplementation(({ action }: { action: string }) =>
    Promise.resolve(action === "editorStatus" ? { prepared: false, saved: false, ...status } : {}),
  );
const mod = (id: string, overrides: Record<string, unknown> = {}) => ({
  id: `figcraft:${id}`,
  appId: "figcraft",
  name: `Mod ${id}`,
  installed: false,
  canUndo: false,
  phase: "idle",
  description: "",
  ...overrides,
});
const NOW = Date.UTC(2026, 11, 18);
const context = {
  current: () => true,
  threadId: "chat",
  threadKey: "local:chat",
  installReviewed: vi.fn(),
};

beforeEach(() => {
  host.painted.clear();
  host.health = "unknown";
  vi.setSystemTime(NOW);
  vi.clearAllMocks();
  host.reviewed = { items: [] };
  host.native = null;
  host.tabs = new Map();
  host.flags = [];
  host.visible = null;
  host.workspace = null;
  host.stage = undefined;
  host.localWeb = [];
  host.installed = true;
  host.acquire.mockResolvedValue(true);
  useLauncherThreads.setState(new Map(), true);
  editorStatus({});
  host.toggle.mockImplementation((_app: string, id: string, on: boolean) => {
    host.flags = on ? [...host.flags, id] : host.flags.filter((flag) => flag !== id);
  });
});

afterEach(() => {
  vi.useRealTimers();
});

it("follows a stock app into dev mode and reports a rebuild as work in progress, not a closed app", async () => {
  host.tabs.set("figcraft", { url: "https://figcraft.artcraft.invalid/" });
  host.reviewed = { items: [mod("a", { installed: true }), mod("b")] };
  expect(await readLiveAppState("figcraft", "chat")).toEqual({
    appId: "figcraft",
    displayName: "FigCraft",
    kind: "stock-prebuilt",
    supportsSourceEditing: true,
    running: true,
    mode: "stock",
    devServer: null,
    workspace: null,
    activeJobs: [],
    installedMods: [
      { id: "figcraft:a", title: "Mod a", installed: true, enabled: true },
      { id: "original-tabs", title: "original-tabs", installed: true, enabled: true },
    ],
    availableModsCount: 1,
    lastError: null,
  });

  // Dev mode: the source checkout is prepared and its first build is running.
  host.workspace = "/managed/figcraft";
  editorStatus({
    prepared: true,
    building: true,
    buildAction: "prepare",
    buildStartedAt: NOW - 42_000,
    editionUrl: "https://figcraft.artcraft.invalid/",
  });
  // The tab closes its view while the edition reloads; the host answers "App is closed." meanwhile.
  host.tabs.delete("figcraft");
  let finish!: () => void;
  const restart = trackAppRestart("figcraft", () => new Promise<void>((done) => (finish = done)));
  const during = await readLiveAppState("figcraft", "chat");
  expect(during).toMatchObject({
    kind: "local-source-dev",
    mode: "dev",
    running: true,
    workspace: "/managed/figcraft",
    devServer: { url: "https://figcraft.artcraft.invalid/", port: null, healthy: false },
    activeJobs: [
      { kind: "restart", stage: "restarting" },
      { kind: "build", stage: "prepare", elapsedSeconds: 42 },
    ],
  });
  finish();
  await restart;
  host.tabs.set("figcraft", { url: "https://figcraft.artcraft.invalid/" });
  editorStatus({ prepared: true, editionUrl: "https://figcraft.artcraft.invalid/" });
  // The tab URL matches, but no frame has painted it yet: that is unknown, not healthy.
  expect(await readLiveAppState("figcraft", "chat")).toMatchObject({
    mode: "dev",
    running: true,
    activeJobs: [],
    devServer: { healthy: null },
  });
  // A paint from some other guest (an earlier address) proves nothing about this one.
  host.painted.add("figcraft https://old.artcraft.invalid/");
  expect(await readLiveAppState("figcraft", "chat")).toMatchObject({
    devServer: { healthy: null },
  });
  host.painted.add("figcraft https://figcraft.artcraft.invalid/");
  expect(await readLiveAppState("figcraft", "chat")).toMatchObject({
    devServer: { healthy: true },
  });
  // A reload forgets the receipt, so the next read is unknown again until the new frame paints.
  host.painted.clear();
  expect(await readLiveAppState("figcraft", "chat")).toMatchObject({
    devServer: { healthy: null },
  });
});

it("shows T3 replay progress and preserves a deferred Mac rebuild result", async () => {
  host.reviewed = {
    items: [mod("sidebar", { appId: "t3", installed: true, updateAvailable: true })],
  };
  const listed = await appControl({ action: "listMods", app: "T3" }, context);
  expect(listed.mods?.find((item) => item.installed)).toMatchObject({ updateAvailable: true });
  host.source.mockResolvedValueOnce({ updating: true, buildStartedAt: NOW - 8_000 });
  expect((await readLiveAppState("t3"))?.activeJobs).toEqual([
    { kind: "update", stage: "updating", title: "T3", elapsedSeconds: 8 },
  ]);
  host.manage.mockResolvedValueOnce({
    status: "busy",
    message: "Waiting for active work.",
    reopenBlocked: true,
  });
  host.source
    .mockResolvedValueOnce({ saved: true })
    .mockResolvedValueOnce({ building: true, buildStartedAt: NOW - 1_000 });
  expect(await appControl({ app: "t3", action: "rebuild" }, context)).toMatchObject({
    status: "busy",
    state: { activeJobs: [{ kind: "build", elapsedSeconds: 1 }] },
  });
  expect(host.productionBuild).not.toHaveBeenCalled();
});

it("reports a pending mod install, a local server and the last failure", async () => {
  host.tabs.set("figcraft", { url: "http://127.0.0.1:5173/board" });
  host.stage = { stage: "downloading", startedAt: NOW - 3000 };
  host.reviewed = {
    items: [
      mod("a", { phase: "building", operation: "install" }),
      mod("b", { phase: "failed", error: "This mod overlaps installed changes." }),
    ],
  };
  editorStatus({ lastBuild: { outcome: "failed", durationMs: 10, message: "tsc failed" } });
  expect(await readLiveAppState("figcraft")).toMatchObject({
    devServer: { url: "http://127.0.0.1:5173/", port: 5173, healthy: false },
    activeJobs: [
      { kind: "setup", stage: "downloading", elapsedSeconds: 3 },
      { kind: "install", title: "Mod a", stage: "building" },
    ],
    lastError: "tsc failed",
  });
});

it("installs, stacks and removes mods through the Store's own actions", async () => {
  host.reviewed = {
    items: [mod("a"), mod("b"), mod("c", { installed: true })],
  };
  const installed = await appControl(
    { app: "figcraft", action: "installMod", mods: ["figcraft:a", "figcraft:b"] },
    context,
  );
  expect(context.installReviewed).toHaveBeenCalledWith(["figcraft:a", "figcraft:b"]);
  expect(installed).toMatchObject({
    status: "ok",
    message: expect.stringContaining("Installing figcraft:a, figcraft:b in the background"),
    state: { appId: "figcraft" },
  });

  host.remove.mockImplementationOnce(async () => {
    host.reviewed.items[2]!.installed = false;
  });
  const removed = await appControl(
    { app: "figcraft", action: "removeMod", mods: ["figcraft:c", "original-tabs"] },
    context,
  );
  expect(host.remove).toHaveBeenCalledWith("figcraft:c", "figcraft");
  // original-tabs is inverted: turning it off stores its opt-out flag.
  expect(host.toggle).toHaveBeenCalledWith("figcraft", "original-tabs", true);
  expect(removed).toMatchObject({
    status: "ok",
    message: "Removed: figcraft:c, original-tabs.",
  });

  expect(
    await appControl({ app: "figcraft", action: "installMod", mods: ["figcraft:zzz"] }, context),
  ).toMatchObject({ status: "failed", message: expect.stringContaining("app_list_mods") });
  expect(await appControl({ app: "figcraft", action: "listMods" }, context)).toMatchObject({
    mods: [
      { id: "figcraft:a", installed: false },
      { id: "figcraft:b", installed: false },
      { id: "figcraft:c", installed: false },
      { id: "original-tabs", installed: true, enabled: false },
    ],
  });
});

it("lists Plannotator's enabled mods from the host, the same source as Installed and uninstall", async () => {
  host.tabs.set("plannotator", { url: "http://127.0.0.1:19432/" });
  host.localWeb = [
    { id: "check-anchors", name: "Check anchors", description: "", enabled: true },
    { id: "check-overlaps", name: "Check overlaps", description: "", enabled: true },
  ];
  expect(await readLiveAppState("plannotator")).toMatchObject({
    supportsSourceEditing: false,
    installedMods: [
      { id: "check-anchors", installed: true, enabled: true },
      { id: "check-overlaps", installed: true, enabled: true },
    ],
    availableModsCount: 0,
  });
  host.changeLocalWeb.mockImplementation(async (_app: string, id: string, enabled: boolean) => {
    host.localWeb = host.localWeb.map((mod) => (mod.id === id ? { ...mod, enabled } : mod));
    return host.localWeb;
  });
  expect(
    await appControl({ app: "plannotator", action: "removeMod", mods: ["check-anchors"] }, context),
  ).toMatchObject({
    status: "ok",
    message: "Removed: check-anchors.",
    state: { installedMods: [{ id: "check-overlaps" }], availableModsCount: 1 },
  });
  expect(host.changeLocalWeb).toHaveBeenCalledWith("plannotator", "check-anchors", false);
  // A transient success without a saved parent must not enable the mod.
  host.installed = false;
  expect(
    await appControl(
      { app: "plannotator", action: "installMod", mods: ["check-anchors"] },
      context,
    ),
  ).toMatchObject({ status: "failed" });
  expect(host.changeLocalWeb).toHaveBeenCalledOnce();
  host.acquire.mockImplementationOnce(async () => (host.installed = true));
  expect(
    await appControl(
      { app: "plannotator", action: "installMod", mods: ["check-anchors"] },
      context,
    ),
  ).toMatchObject({ status: "ok" });
  expect(host.changeLocalWeb).toHaveBeenLastCalledWith("plannotator", "check-anchors", true);
});

it("never redirects a listed browser mod to the active tab, or mutates for a stale run", async () => {
  const shared = { id: "ask-my-tabs", name: "Ask My Tabs", enabled: true };
  host.native = { id: "zen", installed: true, running: true, mods: [shared] };
  showThreadTab(context.threadKey, "editor:zen", true);
  const listed = await appControl({ action: "listMods" }, context);
  expect(listed.mods?.[0]).toMatchObject({
    id: shared.id,
    installed: false,
    configured: true,
    enabled: false,
  });
  expect(listed.state?.installedMods).toEqual([]);
  showThreadTab(context.threadKey, "editor:brave", true);
  const remove = { action: "removeMod", mods: [shared.id] } as const;
  expect((await appControl(remove, context)).status).not.toBe("ok");
  let active = true;
  const pending = appControl({ ...remove, app: "zen" }, { ...context, current: () => active });
  active = false;
  expect((await pending).status).not.toBe("ok");
  expect(host.setMod).not.toHaveBeenCalled();
  host.setMod.mockImplementationOnce(async () => {
    host.native = { ...host.native, mods: [{ ...shared, enabled: false }] };
    return host.native;
  });
  const explicit = await appControl({ ...remove, app: "zen" }, context);
  expect(explicit).toMatchObject({ status: "ok", state: { appId: "zen", installedMods: [] } });
  expect(host.setMod).toHaveBeenCalledExactlyOnceWith("zen", shared.id, false);
});

it("never remounts a replacement tab after a production build", async () => {
  const { handleAppReloads } = await import("./appRestarts");
  const reload = vi.fn(async () => "reopened" as const);
  const stop = handleAppReloads(reload);
  try {
    const url = "https://figcraft.artcraft.invalid/";
    host.tabs.set("figcraft", { url });
    host.productionBuild
      .mockResolvedValueOnce({ rebuildable: true })
      .mockImplementationOnce(async () => {
        host.tabs.set("figcraft", { url });
      });
    expect(await appControl({ app: "figcraft", action: "rebuild" }, context)).toMatchObject({
      status: "busy",
    });
    expect(reload).not.toHaveBeenCalled();
  } finally {
    stop();
  }
});

it.each(["declined", "failed", "blocked", "unverified"] as const)(
  "does not report a %s reload as successful even after a successful build",
  async (outcome) => {
    const { handleAppReloads } = await import("./appRestarts");
    const stop = handleAppReloads(async () => outcome);
    try {
      host.tabs.set("figcraft", { url: "https://figcraft.artcraft.invalid/" });
      host.productionBuild.mockResolvedValue({ rebuildable: true });
      const result = await appControl({ app: "figcraft", action: "rebuild" }, context);
      expect(result.status).not.toBe("ok");
      expect(result.message).toContain("Rebuilt FigCraft");
      expect(result.message).not.toMatch(/reloaded/i);
    } finally {
      stop();
    }
  },
);

it("reports a blocked PhotoCraft reload without claiming the new version is active", async () => {
  const { handleAppReloads } = await import("./appRestarts");
  const stop = handleAppReloads(async () => "blocked");
  try {
    host.tabs.set("photocraft", { url: "https://photocraft.artcraft.invalid/" });
    expect(await appControl({ app: "photocraft", action: "rebuild" }, context)).toMatchObject({
      status: "busy",
      message: expect.stringContaining("Save your changes"),
    });
  } finally {
    stop();
  }
});

it("keeps loopback health unknown without live proof, even after a successful build", async () => {
  host.tabs.set("figcraft", {
    url: "http://127.0.0.1:5173/board",
    loadingMods: new Set(["figcraft:a"]),
  });
  host.reviewed = { items: [mod("a", { installed: true })] };
  editorStatus({ prepared: true, lastBuild: { outcome: "succeeded", durationMs: 10 } });
  expect(await readLiveAppState("figcraft")).toMatchObject({
    devServer: { healthy: null, lastBuild: "succeeded" },
    installedMods: [{ id: "figcraft:a", installed: true, enabled: false }, { id: "original-tabs" }],
  });
});

function nativeFixture(app = "zed") {
  host.native = {
    id: app,
    installed: true,
    source: "managed",
    verified: true,
    running: true,
    canRollbackEdit: true,
    profileEditId: "backup",
    editableWorkspace: "/profiles/" + app,
    mods: [{ id: "contrast", name: "Contrast", enabled: true }],
  };
  const status = {
    running: true,
    changesPending: true,
    autoReload: true,
    applyMode: app === "ghostty" ? "manual" : "restart",
    changeToken: "private",
  };
  const reload = vi.fn(async () => ({ ...status, changesPending: false, reload: "reloaded" }));
  host.source.mockImplementation(async ({ action }) => {
    if (action === "nativeReloadStatus") return { nativeReload: { ...status } };
    if (action === "nativeReload") return { nativeReload: await reload() };
    throw new Error("Unexpected action");
  });
  return { status, reload };
}

it.each([
  ["meetily", "0.5.1", "correct-transcript", "Correct transcript", "Label speakers"],
  ["meetily", "0.5.1", "label-speakers", "Label speakers", "Correct transcript"],
  ["anarlog", "2.0.22", "check-summary-details", "Check summary details", "Find missed notes"],
  ["anarlog", "2.0.22", "find-missed-notes", "Find missed notes", "Check summary details"],
] as const)("verifies %s %s %s without claiming a live edit", async (app, version, id, on, off) => {
  const { nativeExternalListing } = await import("./nativeExternalClient");
  const listing = nativeExternalListing(app);
  nativeFixture(app);
  const saved = (enabled: boolean) => ({
    ...host.native,
    version,
    pinnedVersion: version,
    appPath: "/private/test.app",
    profileDir: "/private/profile",
    editableWorkspace: "",
    canRollbackEdit: false,
    enabledMods: enabled ? [id] : [],
    mods: listing?.mods.map((mod) => ({ ...mod, enabled: enabled && mod.id === id })),
  });
  host.native = saved(false);
  host.setMod.mockImplementationOnce(async () => {
    host.native = saved(true);
    return host.native;
  });
  const result = await appControl({ action: "installMod", app, mods: [id] }, context);
  expect(result.status).toBe("ok");
  expect(result.state?.installedMods).toMatchObject([{ id, configured: true, enabled: null }]);
  for (const text of [
    version,
    on + " is on",
    off + " is off",
    "macOS menu bar",
    ...(app === "anarlog"
      ? ["Summary and Transcript", "Memo and Summary", "Mark reviewed"]
      : ["Replace or Replace all", "Label selection"]),
  ])
    expect(result.message).toContain(text);
  expect(result.message.match(/explicitly attached/g)).toHaveLength(1);
  expect(result.state?.native?.nextStep.match(/explicitly attached/g)).toHaveLength(1);
  expect(JSON.stringify(result)).not.toContain("/private/");
  host.setMod.mockResolvedValueOnce(saved(false));
  const stale = await appControl({ action: "removeMod", app, mods: [id] }, context);
  expect(stale.status).toBe("failed");
  host.native = { ...saved(true), verified: false };
  const unverified = (await readLiveAppState(app))?.native?.nextStep;
  expect(unverified).not.toContain("macOS menu bar");
  expect(unverified?.match(/explicitly attached/g)).toHaveLength(1);
});

it.each([
  ["transcript-corrections", "Fix transcript terms", "Check captions"],
  ["caption-check", "Check captions", "Fix transcript terms"],
] as const)(
  "verifies the OpenWhispr %s switch without claiming a live edit",
  async (id, on, off) => {
    const app = "openwhispr";
    const { nativeExternalListing } = await import("./nativeExternalClient");
    const listing = nativeExternalListing(app);
    nativeFixture(app);
    const saved = (enabled: boolean) => ({
      ...host.native,
      version: "1.12.8",
      pinnedVersion: "1.12.8",
      appPath: "/private/test.app",
      profileDir: "/private/profile",
      editableWorkspace: "",
      canRollbackEdit: false,
      enabledMods: enabled ? [id] : [],
      mods: listing?.mods.map((mod) => ({ ...mod, enabled: enabled && mod.id === id })),
    });
    host.native = saved(false);
    host.setMod.mockImplementationOnce(async () => {
      host.native = saved(true);
      return host.native;
    });
    const result = await appControl({ action: "installMod", app, mods: [id] }, context);
    expect(result.status).toBe("ok");
    expect(result.state?.installedMods).toMatchObject([{ id, configured: true, enabled: null }]);
    for (const text of [
      "1.12.8",
      on + " is on",
      off + " is off",
      "macOS menu bar",
      "Save corrected copy",
      "Save WebVTT",
    ])
      expect(result.message).toContain(text);
    expect(result.message.match(/explicitly provides/g)).toHaveLength(1);
    expect(result.state?.native?.nextStep.match(/explicitly provides/g)).toHaveLength(1);
    expect(JSON.stringify(result)).not.toContain("/private/");
    host.setMod.mockResolvedValueOnce(saved(false));
    const stale = await appControl({ action: "removeMod", app, mods: [id] }, context);
    expect(stale.status).toBe("failed");
    host.native = { ...saved(true), verified: false };
    const unverified = (await readLiveAppState(app))?.native?.nextStep;
    expect(unverified).not.toContain("macOS menu bar");
    expect(unverified?.match(/explicitly provides/g)).toHaveLength(1);
  },
);

it.each([
  {
    app: "hex",
    version: "3.9.1",
    id: "batch-transcription",
    location: "macOS menu bar",
    details: [
      "Batch transcription is on",
      "Vocabulary from writing is off",
      "Choose recordings…",
      "Find terms",
    ],
  },
  {
    app: "handy",
    version: "0.10.3",
    id: "spoken-formatting",
    location: "Handy’s panel",
    details: [
      "Spoken formatting is on",
      "Voice snippets is off",
      "Edit a copy",
      "Format selection",
      "Expand selection",
    ],
  },
])("verifies $app switches separately from the running guest", async (fixture) => {
  const { app, id, version, location, details } = fixture;
  const { nativeExternalListing } = await import("./nativeExternalClient");
  const listing = nativeExternalListing(app);
  expect(listing?.version).toBe(version);
  nativeFixture(app);
  const saved = (on: boolean) => ({
    ...host.native,
    version,
    pinnedVersion: version,
    appPath: "/private/test.app",
    profileDir: "/private/profile",
    editableWorkspace: "",
    canRollbackEdit: false,
    enabledMods: on ? [id] : [],
    mods: listing?.mods.map((mod) => ({ ...mod, enabled: on && mod.id === id })),
  });
  host.native = saved(false);
  host.setMod.mockImplementationOnce(async () => {
    host.native = saved(true);
    return host.native;
  });
  const reply = await appControl({ action: "installMod", app, mods: [id] }, context);
  expect(reply.status).toBe("ok");
  expect(host.setMod).toHaveBeenCalledWith(app, id, true);
  for (const part of [version, location, ...details]) expect(reply.message).toContain(part);
  expect(reply.state?.native?.nextStep).toBe(reply.message);
  expect(reply.state?.installedMods).toMatchObject([{ id, configured: true, enabled: null }]);
  expect(JSON.stringify(reply)).not.toContain("/private/");

  // An acknowledged write must agree with the next independent status read.
  host.setMod.mockResolvedValueOnce(saved(false));
  const stale = await appControl({ action: "removeMod", app, mods: [id] }, context);
  expect(stale.status).toBe("failed");
  expect(stale.message).toContain("Could not verify");
  host.native = { ...saved(true), verified: false };
  const unverified = (await readLiveAppState(app))?.native?.nextStep;
  expect(unverified).not.toContain(details[0]);
  if (app === "hex") expect(unverified).not.toContain(location);
});

it("reads the native process and policy without treating saved settings as running mods", async () => {
  const { status, reload } = nativeFixture();
  const pending = await appControl({ action: "listMods", app: "zed" }, context);
  expect(pending).toMatchObject({
    state: {
      running: true,
      native: {
        changesPending: true,
        applyMode: "restart",
        autoReload: true,
        canRollbackEdit: true,
      },
    },
    mods: [{ id: "contrast", installed: true, configured: true, enabled: null }],
  });
  expect(JSON.stringify(pending)).not.toContain("private");
  status.running = false;
  status.changesPending = false;
  host.native = { ...host.native, running: false };
  expect(await readLiveAppState("zed")).toMatchObject({
    running: false,
    installedMods: [{ installed: true, configured: true, enabled: false }],
  });
  expect(reload).not.toHaveBeenCalled();
});

it.each(["dbeaver", "appflowy", "mailspring"])(
  "reads %s through its own client and preserves an unknown process",
  async (app) => {
    host.tabs.set(app, { url: "http://localhost:5000" });
    host.source.mockImplementation(async ({ action }) =>
      action === app + "Status" ? { [app]: { running: true } } : {},
    );
    expect(await readLiveAppState(app)).toMatchObject({ running: true, devServer: null });
    host.source.mockRejectedValue(new Error("private"));
    expect(await readLiveAppState(app)).toMatchObject({ running: null, devServer: null });
    expect((await appControl({ action: "rebuild", app }, context)).status).toBe("unavailable");
  },
);

it("does not clear DBeaver's restart requirement just because the reload baseline is new", async () => {
  const dbeaver = {
    running: true,
    installed: true,
    source: "managed",
    verified: true,
    studioRestartRequired: true,
  };
  const nativeReload = {
    running: true,
    changesPending: false,
    applyMode: "restart",
    autoReload: false,
  };
  host.source.mockImplementation(async ({ action }) =>
    action === "dbeaverStatus"
      ? { dbeaver }
      : { nativeReload: { ...nativeReload, reload: "reloaded" } },
  );
  expect(await appControl({ app: "dbeaver", action: "rebuild" }, context)).toMatchObject({
    status: "busy",
    state: { native: { changesPending: true } },
  });
  dbeaver.studioRestartRequired = false;
  expect(await appControl({ app: "dbeaver", action: "rebuild" }, context)).toMatchObject({
    status: "ok",
    state: { native: { changesPending: false } },
  });
});

it("leaves an up-to-date native window alone instead of restarting it to show it", async () => {
  const { status, reload } = nativeFixture();
  status.changesPending = false;
  const reply = await appControl({ app: "zed", action: "rebuild" }, context);
  expect(reply).toMatchObject({
    status: "unavailable",
    state: { running: true, native: { changesPending: false } },
  });
  expect(reload).not.toHaveBeenCalled();
});

it("does not report an unreadable native mod catalog as empty", async () => {
  nativeFixture();
  host.native = null;
  const reply = await appControl({ app: "zed", action: "listMods" }, context);
  expect(reply).toMatchObject({ status: "unavailable", state: { running: null } });
  expect(reply.mods).toBeUndefined();
});

it("refuses unknown reload state before sending a native quit request", async () => {
  const { status, reload } = nativeFixture();
  Reflect.deleteProperty(status, "changesPending");
  const reply = await appControl({ app: "zed", action: "rebuild" }, context);
  expect(reply.status).toBe("unavailable");
  expect(reload).not.toHaveBeenCalled();
});

it.each([true, false])(
  "leaves Ghostty manual even with a saved auto preference (running %s)",
  async (running) => {
    const { status } = nativeFixture("ghostty");
    status.running = running;
    status.changesPending = running;
    host.native = { ...host.native, running };
    const reply = await appControl({ app: "ghostty", action: "rebuild" }, context);
    expect(reply).toMatchObject({
      status: "busy",
      message: expect.stringContaining("⌘⇧,"),
      state: { running, native: { applyMode: "manual", autoReload: false } },
    });
    expect(host.source.mock.calls.map(([input]) => input.action)).toEqual(["nativeReloadStatus"]);
  },
);

it.each([
  "pending",
  "pending reply",
  "blocked",
  "failed",
  "stopped",
  "missing",
  "stale",
  "unverified",
  "fresh",
  "opened",
  "lost turn",
  "moved profile",
  "wrong app",
])("checks fresh native state after a %s reload", async (scenario) => {
  const { status, reload } = nativeFixture();
  const target = { app: "zed", action: "rebuild" } as const;
  let active = true;
  host.tabs.set("zed", { url: "" });
  if (scenario === "opened") {
    status.running = false;
    status.changesPending = false;
    host.native = { ...host.native, running: false };
  }
  reload.mockImplementation(async () => {
    if (scenario === "lost turn") active = false;
    if (scenario === "wrong app") host.native = { ...host.native, id: "ghostty" };
    if (scenario === "moved profile") host.native = { ...host.native, editableWorkspace: "/other" };
    if (scenario === "stale") host.tabs.set("zed", { url: "" });
    if (scenario === "failed") throw new Error("private");
    if (scenario === "missing") host.source.mockResolvedValue({});
    status.changesPending = scenario === "pending";
    status.running = scenario !== "stopped";
    host.native = { ...host.native, running: status.running, verified: scenario !== "unverified" };
    return {
      ...status,
      running: true,
      changesPending: false,
      reload:
        scenario === "pending reply"
          ? "pending"
          : scenario === "blocked"
            ? "blocked"
            : scenario === "opened"
              ? "opened"
              : "reloaded",
    };
  });
  const reply = await appControl(target, { ...context, current: () => active });
  expect(reload).toHaveBeenCalledOnce();
  expect(JSON.stringify(reply)).not.toContain("private");
  if (scenario === "fresh" || scenario === "opened") {
    expect(reply).toMatchObject({
      status: "ok",
      message: expect.stringContaining(scenario === "opened" ? "Opened" : "Reloaded"),
      state: { running: true, native: { changesPending: false } },
    });
  } else {
    expect(reply.status).not.toBe("ok");
    if (scenario === "pending") expect(reply.state?.native?.changesPending).toBe(true);
    if (scenario === "failed") expect(reply.status).toBe("failed");
    if (scenario === "stale" || scenario === "lost turn") expect(reply.state).toBeUndefined();
  }
});

it("does not dispatch when the reload reader fails or the external status is missing", async () => {
  nativeFixture();
  host.source.mockResolvedValue({});
  const target = { app: "zed", action: "rebuild" } as const;
  expect((await appControl(target, context)).status).toBe("unavailable");
  host.native = null;
  expect((await appControl(target, context)).status).toBe("unavailable");
  expect(host.source.mock.calls.every(([input]) => input.action === "nativeReloadStatus")).toBe(
    true,
  );
});

it("rebuilds and reloads an embedded app", async () => {
  const { handleAppReloads } = await import("./appRestarts");
  const reload = vi.fn(async () => "reopened" as const);
  const stop = handleAppReloads(reload);
  host.tabs.set("figcraft", { url: "https://figcraft.artcraft.invalid/" });
  host.productionBuild.mockImplementation((_id: string, command: string) =>
    Promise.resolve({ paused: false, building: false, rebuildable: command === "status" }),
  );
  expect(await appControl({ app: "figcraft", action: "rebuild" }, context)).toMatchObject({
    status: "ok",
    message: "Rebuilt FigCraft and reloaded it.",
  });
  expect(host.productionBuild.mock.calls).toEqual([
    ["figcraft", "status"],
    ["figcraft", "rebuild"],
  ]);
  expect(reload).toHaveBeenCalledWith("figcraft", expect.any(Function));
  stop();
});

it("keeps native profile instructions separate from source edits and starter mods", async () => {
  nativeFixture("ghostty");
  host.native = {
    ...host.native,
    mods: [{ id: "agent-split", name: "Agent split", enabled: false }],
  };
  host.setMod.mockImplementationOnce(async () => {
    host.native = {
      ...host.native,
      mods: [{ id: "agent-split", name: "Agent split", enabled: true }],
    };
    return host.native;
  });
  expect(
    await appControl({ app: "ghostty", action: "installMod", mods: ["agent-split"] }, context),
  ).toMatchObject({ status: "ok" });
  expect(host.setMod).toHaveBeenCalledWith("ghostty", "agent-split", true);
  host.prepareEdit.mockResolvedValueOnce({
    status: { ...host.native, profileEditId: "old" },
    workspace: "/profiles/ghostty",
    prompt: "Edit the config.",
  });
  const unverified = await appControl({ app: "ghostty", action: "dev" }, context);
  expect(unverified.status).toBe("unavailable");
  expect(unverified.workspace).toBeUndefined();
  host.prepareEdit.mockResolvedValue({
    status: host.native,
    workspace: "/profiles/ghostty",
    prompt: "Edit the config.",
  });
  expect(await appControl({ app: "ghostty", action: "dev" }, context)).toMatchObject({
    status: "ok",
    message: expect.stringMatching(/⌘⇧,.*Undo prompt edits/),
    workspace: "/profiles/ghostty",
    state: { installedMods: [{ id: "agent-split", configured: true, enabled: null }] },
  });
});

it("opens the mod listing only once this chat's change has one", async () => {
  expect(await appControl({ app: "figcraft", action: "publish" }, context)).toMatchObject({
    status: "unavailable",
  });
  host.workspace = "/managed/figcraft";
  expect(await appControl({ app: "figcraft", action: "publish" }, context)).toMatchObject({
    status: "needs_listing",
    publishBlockReason: "listing_missing",
    workspace: "/managed/figcraft",
    message: expect.stringMatching(/before\/result.*no fake images.*app_open_publish_mod/i),
  });
  expect(host.showListing).not.toHaveBeenCalled();
  let signInRequired: "store" | "github" | undefined;
  let incomplete = true;
  host.source.mockImplementation(({ action }: { action: string }) =>
    Promise.resolve(
      action === "sourceDraft"
        ? { proposalStamp: "saved" }
        : action === "modProposal"
          ? incomplete
            ? { incompleteMod: { missingScreenshots: [2] } }
            : {
                modDraft: {},
                proposalDigest: "verified",
                ...(signInRequired
                  ? { signInRequired, receiptError: "Do not relay raw errors" }
                  : { destination: { account: "private account" } }),
              }
          : { prepared: true, saved: true },
    ),
  );
  host.visible = "figcraft";
  const partial = await appControl({ app: "figcraft", action: "publish" }, context);
  expect(partial.status).toBe("needs_listing");
  expect(partial.message).toContain("tile-2.png");
  expect(partial.message).not.toContain("tile-1.png");
  expect(host.showListing).not.toHaveBeenCalled();
  expect(partial.publishBlockReason).toBe("screenshots_missing");
  for (const reason of ["listing_invalid", "preview_missing"]) {
    host.source
      .mockImplementationOnce(async () => ({ saved: true }))
      .mockImplementationOnce(async () => ({ proposalStamp: "saved" }))
      .mockImplementationOnce(async () => {
        if (reason === "listing_invalid") throw new Error("Wrong version");
        return {};
      });
    expect(await appControl({ app: "figcraft", action: "publish" }, context)).toMatchObject({
      status: "needs_listing",
      publishBlockReason: reason,
      message: expect.stringContaining("retry app_open_publish_mod"),
    });
    expect(host.showListing).not.toHaveBeenCalled();
  }
  incomplete = false;
  expect(await appControl({ app: "figcraft", action: "publish" }, context)).toMatchObject({
    status: "ok",
    message: expect.stringContaining("Only the person can export a ZIP or publish it"),
  });
  expect(host.showListing).toHaveBeenCalledWith("/managed/figcraft", "message:edit", "figcraft");
  expect(host.source).toHaveBeenCalledWith(
    expect.objectContaining({ action: "modProposal", includeDestination: true }),
  );
  for (const service of ["store", "github"] as const) {
    signInRequired = service;
    const answer = await appControl({ app: "figcraft", action: "publish" }, context);
    expect(answer.status).toBe("ok");
    expect(answer.message).toContain(
      service === "store" ? "sign in to Agent Native" : "sign in to GitHub CLI",
    );
    expect(answer.message).toContain("No confirmation button");
    expect(answer.message).not.toContain("Do not relay raw errors");
  }
});

it("returns mod descriptions in app_list_mods while keeping liveAppState.installedMods lean", async () => {
  host.reviewed = {
    items: [
      mod("gaps", {
        name: "Compare gaps",
        description: "Spot the one uneven gap in a row of cards.",
        installed: true,
      }),
      mod("grid", {
        name: "Export grid",
        description: "  Keep the graph paper behind a floor plan when saving as PNG.  ",
      }),
    ],
  };
  const listed = await appControl({ app: "figcraft", action: "listMods" }, context);
  expect(listed.mods).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        id: "figcraft:gaps",
        title: "Compare gaps",
        description: "Spot the one uneven gap in a row of cards.",
        installed: true,
      }),
      expect.objectContaining({
        id: "figcraft:grid",
        title: "Export grid",
        description: "Keep the graph paper behind a floor plan when saving as PNG.",
        installed: false,
      }),
    ]),
  );
  expect(listed.state?.installedMods).not.toContainEqual(
    expect.objectContaining({ description: expect.anything() }),
  );

  host.native = {
    id: "ghostty",
    installed: true,
    running: true,
    mods: [
      {
        id: "agent-split",
        name: "Agent split",
        summary: "Keep a chat split open beside Ghostty.",
        enabled: false,
      },
    ],
  };
  const nativeListed = await appControl({ app: "ghostty", action: "listMods" }, context);
  expect(nativeListed.mods).toEqual([
    expect.objectContaining({
      id: "agent-split",
      title: "Agent split",
      description: "Keep a chat split open beside Ghostty.",
      installed: false,
    }),
  ]);
});

it("resolves a saved app workspace for publish across chats without setup gates and guards unsaved or unsupported apps", async () => {
  expect(await appControl({ app: "plannotator", action: "publish" }, context)).toMatchObject({
    status: "unavailable",
    message: expect.stringContaining("does not support publishing source mods"),
  });

  // Unsaved edits in a prepared checkout with no saved change yet must apply before listing.
  host.workspace = "/managed/figcraft";
  host.source.mockImplementation(({ action }: { action: string }) =>
    Promise.resolve(
      action === "editorStatus"
        ? { prepared: true, saved: false }
        : action === "sourceDraft"
          ? { draftDigest: "unsaved-sha" }
          : {},
    ),
  );
  expect(await appControl({ app: "figcraft", action: "publish" }, context)).toMatchObject({
    status: "unavailable",
    workspace: "/managed/figcraft",
    publishBlockReason: "unsaved_edits",
    message: expect.stringContaining("agent_native_apply_source"),
  });

  // A new chat after a tab switch or restart resolves the saved workspace automatically.
  host.workspace = null;
  host.source.mockImplementation(({ action }: { action: string }) =>
    Promise.resolve(
      action === "editorStatus"
        ? { prepared: true, saved: true }
        : action === "editorPrepare"
          ? { workspace: "/managed/figcraft" }
          : action === "sourceDraft"
            ? { draftDigest: "" }
            : {},
    ),
  );
  expect(await appControl({ app: "figcraft", action: "publish" }, context)).toMatchObject({
    status: "needs_listing",
    workspace: "/managed/figcraft",
  });
  expect(host.source).toHaveBeenCalledWith({
    action: "editorPrepare",
    id: "figcraft",
    authorized: true,
  });
  expect(host.remember).toHaveBeenCalledWith(
    "/managed/figcraft",
    expect.stringMatching(/^publish:/),
    "figcraft",
    undefined,
    "chat",
    true,
  );
});

it("uses the chat's own app tab when no app is named, and never guesses one", async () => {
  expect(await appControl({ action: "state" }, context)).toMatchObject({
    status: "failed",
    message: expect.stringContaining("Pass app"),
  });
  showThreadTab("local:chat", "editor:figcraft", true);
  expect(await appControl({ action: "state" }, context)).toMatchObject({
    status: "ok",
    state: { appId: "figcraft" },
  });
  expect(await launcherAppStateForSend("local:chat", "chat")).toMatchObject({ appId: "figcraft" });
  expect(await appControl({ app: "nope", action: "state" }, context)).toMatchObject({
    status: "unavailable",
  });
});

it("reports a host failure as failed instead of an invalid request", async () => {
  host.reviewed = { items: [mod("c", { installed: true })] };
  host.remove.mockRejectedValueOnce(new Error("The installer is busy."));
  expect(
    await appControl({ app: "figcraft", action: "removeMod", mods: ["figcraft:c"] }, context),
  ).toEqual({ status: "failed", message: "The installer is busy." });
});

it("rejects unclaimed and mixed install selections before inspecting or changing any app", async () => {
  const scoped = { ...context, threadKey: "local:install" };
  for (const mods of [["original-tabs"], ["figcraft:a", "original-tabs"]]) {
    const result = await appControl({ action: "installMod", app: "figcraft", mods }, scoped);
    expect(result.status).toBe("unavailable");
  }
  expect(host.source).not.toHaveBeenCalled();
  expect(host.toggle).not.toHaveBeenCalled();
  expect(context.installReviewed).not.toHaveBeenCalled();
});

it("reports a partially refused batch even when another item queues", async () => {
  host.reviewed = { items: [mod("queued"), mod("working", { phase: "building" })] };
  const result = await appControl(
    { action: "installMod", app: "figcraft", mods: ["figcraft:queued", "figcraft:working"] },
    context,
  );
  expect(result.status).toBe("busy");
  expect(result.message).toContain("Not changed: figcraft:working");
  expect(context.installReviewed).toHaveBeenCalledExactlyOnceWith(["figcraft:queued"]);
});

it("will not mistake default runtime flags for an installed app or a saved mod", async () => {
  host.installed = false;
  host.acquire.mockResolvedValueOnce(true);
  const result = await appControl(
    { action: "installMod", app: "figcraft", mods: ["original-tabs"] },
    context,
  );
  expect(result.status).not.toBe("ok");
  expect(host.toggle).not.toHaveBeenCalled();
  const listed = await appControl({ action: "listMods", app: "figcraft" }, context);
  expect(listed.mods).toContainEqual(
    expect.objectContaining({ id: "original-tabs", installed: false, enabled: false }),
  );
});

it("reports a saved local preference as pending when the guest did not acknowledge it", async () => {
  host.tabs.set("plannotator", { url: "http://127.0.0.1:19432/" });
  const row = { id: "check-anchors", name: "Check anchors", description: "", enabled: false };
  host.localWeb = [row];
  host.changeLocalWeb.mockImplementationOnce(async () => {
    const pending = { ...row, enabled: true, active: false, reopenRequired: true };
    host.localWeb = [pending];
    return host.localWeb;
  });
  const reply = await appControl(
    { app: "plannotator", action: "installMod", mods: [row.id] },
    context,
  );
  expect(reply).toMatchObject({
    status: "ok",
    message: expect.stringMatching(/not active.*Reopen/),
    state: { installedMods: [{ id: row.id, installed: true, enabled: false }] },
  });
  expect(host.pending).toHaveBeenCalledWith([
    { appId: "plannotator", id: "host:check-anchors", update: true },
  ]);
});

it("does not repeat or report an updated mod as active before its new frame paints", async () => {
  const id = "figcraft:sidebar";
  host.tabs.set("figcraft", {
    url: "https://figcraft.artcraft.invalid/",
    loadingMods: new Set([id]),
  });
  host.reviewed = { items: [mod("sidebar", { installed: true })] };
  const reply = await appControl({ app: "figcraft", action: "installMod", mods: [id] }, context);
  expect(reply.message).toContain("not active");
  expect(context.installReviewed).not.toHaveBeenCalled();
  expect(reply.state?.installedMods).toContainEqual(
    expect.objectContaining({ id, enabled: false }),
  );
  host.tabs.get("figcraft")!.loadingMods!.clear();
  const after = await appControl({ app: "figcraft", action: "listMods" }, context);
  expect(after.mods).toContainEqual(expect.objectContaining({ id, enabled: true }));
});

it("prepares a saved app only in its active chat and stops at sign-in", async () => {
  const id = "local:studio";
  host.visible = id;
  const tab = { url: "about:blank", app: { localId: "studio", saved: true, isPrivate: true } };
  host.tabs.set(id, tab);
  const check = () => appControl({ action: "publishApp" }, context);
  threadSelection.current = "other";
  try {
    expect((await check()).status).toBe("unavailable");
    threadSelection.current = context.threadKey;
    expect((await check()).status).toBe("unavailable");
    expect(host.source).not.toHaveBeenCalled();
    tab.app.isPrivate = false;
    host.source.mockImplementation(async ({ action }) =>
      action === "communityGenerate"
        ? { workspace: "/studio", prompt: "Prepare the two images." }
        : {},
    );
    expect(await check()).toMatchObject({
      status: "needs_listing",
      workspace: "/studio",
      message: "Prepare the two images.",
    });
    expect(host.showListing).not.toHaveBeenCalled();
    host.source
      .mockResolvedValueOnce({ workspace: "/studio", prompt: "Check." })
      .mockResolvedValueOnce({ listing: {}, proposalDigest: "digest", signInRequired: "store" });
    expect(await check()).toMatchObject({
      status: "ok",
      message: expect.stringContaining("sign in to Agent Native"),
    });
    expect(host.showListing).toHaveBeenCalledExactlyOnceWith(id, "digest");
    expect(
      (await appControl({ action: "publishApp", confirmation: "invented" }, context)).status,
    ).toBe("unavailable");
    expect(host.source.mock.calls.map(([input]) => input.action)).toEqual([
      "communityGenerate",
      "communityPreview",
      "communityGenerate",
      "communityPreview",
    ]);
  } finally {
    threadSelection.current = null;
  }
});

it("reads a loopback app's health from the host's own session, never from the tab address", async () => {
  host.tabs.set("plannotator", { url: "http://127.0.0.1:41181/" });
  // Nothing vouches for it yet, and an unreadable answer is not an outage either.
  for (const health of ["unknown", "throws"] as const) {
    host.health = health;
    expect(await readLiveAppState("plannotator")).toMatchObject({
      running: true,
      lastError: null,
      devServer: { port: 41181, healthy: null },
    });
  }
  host.health = "up";
  expect(await readLiveAppState("plannotator")).toMatchObject({
    lastError: null,
    devServer: { healthy: true },
  });
  // The page is still open, but its own server stopped answering.
  host.health = "down";
  expect(await readLiveAppState("plannotator")).toMatchObject({
    running: true,
    lastError: "Plannotator stopped answering. Reopen it to continue.",
    devServer: { healthy: false },
  });
});

it("reports host health for a loaded guest tab that has no address, without inventing a server URL", async () => {
  // Production guest tabs are installed with url "": the desktop owns the address.
  host.tabs.set("plannotator", { url: "" });
  host.health = "up";
  expect(await readLiveAppState("plannotator")).toMatchObject({
    running: true,
    health: "up",
    lastError: null,
    devServer: null,
  });
  host.health = "down";
  const down = await readLiveAppState("plannotator");
  expect(down).toMatchObject({
    health: "down",
    lastError: "Plannotator stopped answering. Reopen it to continue.",
    devServer: null,
  });
  expect(JSON.stringify(down)).not.toMatch(/artcraft\.invalid|127\.0\.0\.1|socket/);
  // Unknown and unreadable answers add nothing, so they cannot read as healthy or as an outage.
  for (const health of ["unknown", "throws"] as const) {
    host.health = health;
    const state = await readLiveAppState("plannotator");
    expect(state).not.toHaveProperty("health");
    expect(state).toMatchObject({ lastError: null, devServer: null });
  }
});
