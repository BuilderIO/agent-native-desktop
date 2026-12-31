import { COMPOSITOR_NATIVE_MANIFEST } from "../../../../../agent-native/upstream/packages/mods/desktop/CompositorSupport.ts";
import { afterEach, expect, it, vi } from "vite-plus/test";

// The library is reimported with a fresh storage fixture for each test. Keep
// the live shortcut dispatcher, composer state and telemetry out of these Store tests.
vi.mock("~/shortcuts/dispatcher", () => ({ dispatchMenuAction: vi.fn() }));
vi.mock("~/lib/analytics", () => ({
  trackDesktopEvent: vi.fn(),
  classifyErrorCategory: () => "unknown",
}));
vi.mock("~/lib/utils", () => {
  let target = 0;
  return { randomUUID: () => `00000000-0000-4000-8000-${String(++target).padStart(12, "0")}` };
});

const key = "agent-native:launcher-library:v1";

it("keeps Compositor changes and disk space refusals specific to Get", async () => {
  const { nativeInstallRefusal } = await import("./launcherError");
  const changed = "Compositor changed. Reopen the Store to check the installed version.";
  expect(nativeInstallRefusal("compositor", changed)).toBe("compositorChanged");
  expect(
    nativeInstallRefusal(
      "compositor",
      "Compositor needs 40 MB of free disk space. Free up space and try again.",
    ),
  ).toBe("compositorSpace");
  expect(nativeInstallRefusal("handy", changed)).toBeUndefined();
});

it("shows the required space only for the exact Yogurt setup refusal", async () => {
  const { nativeInstallRefusal, nativeInstallRefusalMessage } = await import("./launcherError");
  const detail = "Yogurt needs 18 GB free before setup. Free up space and try again.";
  expect(nativeInstallRefusal("yogurt", detail)).toBe("yogurtSpace");
  expect(nativeInstallRefusalMessage("yogurtSpace")).toBe(detail);
  expect(nativeInstallRefusal("yogurt", detail + " private path")).toBeUndefined();
  expect(nativeInstallRefusal("handy", detail)).toBeUndefined();
});

it("lists the Compositor version installed by the pinned manifest", async () => {
  const { nativeExternalListing } = await import("./nativeExternalClient");
  expect(nativeExternalListing("compositor")?.version).toBe(COMPOSITOR_NATIVE_MANIFEST.version);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
});

function setup() {
  const store = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => store.set(key, value),
  });
  const ensure = vi.fn(async (id: string) => ({
    url: `t3code://${id}.artcraft.invalid/`,
    version: "1",
    checkedAt: 1000,
  }));
  const remove = vi.fn(async () => {});
  const appOpened = vi.fn(async (_id: string) => {});
  vi.stubGlobal("launcherPackages", { ensure, remove, appOpened });
  return { ensure, remove, appOpened, saved: () => JSON.parse(store.get(key) ?? "{}") };
}

it("observes the saved AI Fill switch even when PhotoCraft has no open tab", async () => {
  setup();
  const photocraft = {
    version: "0.24.6",
    checkedAt: 123,
    schedule: "weekly",
    mods: ["photo-fill"],
  };
  localStorage.setItem(key, JSON.stringify({ installed: { photocraft } }));
  const { photoFillAccess } = await import("./photoFillAccess");
  const setEnabled = vi.spyOn(photoFillAccess, "setEnabled").mockImplementation(() => {});
  const library = await import("./library");
  expect(setEnabled).toHaveBeenCalledWith(true);
  library.toggleMod("photocraft", "photo-fill", false);
  expect(setEnabled).toHaveBeenLastCalledWith(false);
  expect(library.appModFlags("photocraft")).not.toContain("photo-fill");
});

const gridCraftDir = process.env.GRIDCRAFT_PROOF_DIR;
if (gridCraftDir) {
  it("compares GridCraft Get and upgrade with the published workbook", async () => {
    const { saved } = setup();
    const { proveGridCraftRelease } = await import("../../../test/gridcraftRelease");
    await proveGridCraftRelease(gridCraftDir);
    expect(saved().installed.gridcraft.schedule).toBe("manual");
  });
}

it("restores installed apps independently of missing pins and invalid recents", async () => {
  const { saved } = setup();
  const ids = ["memos", "zed", "figcraft", "photocraft"];
  const install = { version: "1", checkedAt: 123, schedule: "weekly", mods: [] };
  const installed = Object.fromEntries(ids.map((id) => [id, install]));
  localStorage.setItem(
    key,
    JSON.stringify({ installed, workspaceProfiles: ["starter"], recent: null }),
  );
  for (let restart = 0; restart < 2; restart++) {
    const library = await import("./library");
    library.togglePin("figcraft");
    expect(saved().installed).toEqual(installed);
    expect(saved().installedProfiles).toEqual([]);
    expect(saved().recent).toEqual([]);
    vi.resetModules();
  }
});

it("retires a cached personal Ghostty receipt without removing a fresh Store install", async () => {
  const { saved } = setup();
  const record = { version: "1.4.0", checkedAt: 123, schedule: "manual", mods: [] };
  for (const replacing of [false, true]) {
    vi.resetModules();
    localStorage.setItem(key, JSON.stringify({ installed: { ghostty: record, zed: record } }));
    const status = Promise.withResolvers<object>();
    vi.stubGlobal("launcherPackages", { source: () => status.promise, t3Supported: true });
    const library = await import("./library");
    if (replacing) library.rememberNativeInstall("ghostty", "1.4.1");
    status.resolve({ nativeExternal: { id: "ghostty", supported: true, installed: false } });
    await vi.waitFor(() => expect(library.isAppInstalled("ghostty")).toBe(replacing));
    expect(saved().installed.zed).toEqual(record);
    if (replacing) expect(saved().installed.ghostty.version).toBe("1.4.1");
  }
});

it("keeps only explicit workspace installs across recent eviction, editor removal and restart", async () => {
  const { saved } = setup();
  const { encodeAppProfileId } = await import("@agent-native/shell/appProfile");
  const old = encodeAppProfileId("beta", "mail");
  const added = encodeAppProfileId("second", "mail");
  localStorage.setItem(
    key,
    JSON.stringify({
      installed: {},
      workspaceProfiles: [old],
      recent: [old, "figcraft"],
      pins: [old],
    }),
  );
  const library = await import("./library");
  const app = { profileId: added };
  library.recordLaunch(app);
  expect(saved().installedProfiles).toEqual([]);
  expect(library.setWorkspaceInstalled(app, true)).toBe(true);
  library.setWorkspaceInstalled(app, true);
  for (let i = 0; i < 18; i++) library.recordLaunch("local:" + i);
  expect(saved().recent).toHaveLength(16);
  expect(saved().recent).not.toContain(added);
  const editor = library.editors.find((app) => app.id === "figcraft")!;
  library.rememberNativeInstall(editor.id, "1");
  expect(saved().installed[editor.id]).toBeDefined();
  await library.removeEditor(editor);
  expect(saved().installed).toEqual({});
  expect(saved().installedProfiles).toEqual([added]);
  vi.resetModules();
  const restarted = await import("./library");
  restarted.recordLaunch("figcraft");
  expect(saved().installedProfiles).toEqual([added]);
  restarted.togglePin(added);
  restarted.setWorkspaceInstalled(app, false);
  restarted.recordLaunch(app);
  expect(saved().pins).toEqual([old]);
  vi.resetModules();
  const reopened = await import("./library");
  reopened.recordLaunch(app);
  expect(saved().installedProfiles).toEqual([]);
  reopened.setWorkspaceInstalled(app, true);
  expect(saved().installedProfiles).toEqual([added]);
});

it("retires Craft Anything from the Store without dropping local preferences on the next save", async () => {
  const { saved, remove, ensure } = setup();
  const id = "craft-anything";
  const previous = { version: "0.7.0", checkedAt: 123, mods: ["grid"], schedule: "manual" };
  localStorage.setItem(
    key,
    JSON.stringify({ installed: { [id]: previous }, pins: [id], recent: [id] }),
  );
  const { editors, togglePin } = await import("./library");
  expect(editors.map((app) => app.id)).not.toContain(id);
  togglePin("figcraft");
  expect(saved().installed[id]).toEqual(previous);
  expect(saved().pins).toContain(id);
  expect(saved().recent).toEqual([id]);
  expect(remove).not.toHaveBeenCalled();
  expect(ensure).not.toHaveBeenCalled();
});

it("includes Univer Sheets in the Store and builds it on this device like PostHog", async () => {
  setup();
  const source = vi.fn(async () => ({
    editionUrl: "t3code://univer.artcraft.invalid/",
    activeVersion: "1.6.3",
  }));
  vi.stubGlobal("launcherPackages", { source, t3Supported: true });
  const { editors, isLocalBuild, canLaunch, canGet, posthogApp, univerApp } =
    await import("./library");
  expect(editors.map((app) => app.id)).toContain("univer");
  expect(isLocalBuild(univerApp)).toBe(true);
  expect(isLocalBuild(posthogApp)).toBe(true);
  expect(isLocalBuild(editors[0]!)).toBe(false);
  expect(canLaunch(univerApp)).toBe(true);
  expect(canGet(univerApp)).toBe(true);

  vi.resetModules();
  vi.stubGlobal("launcherPackages", { ensure: vi.fn(), remove: vi.fn() });
  const webOnly = await import("./library");
  expect(webOnly.canLaunch(webOnly.univerApp)).toBe(false);
  expect(webOnly.canGet(webOnly.univerApp)).toBe(false);
});

it.each(["openpencil", "opendesign", "openslide", "presenton"])(
  "builds %s on Get and reopens the kept source edition",
  async (id) => {
    const { saved } = setup();
    const editionUrl = `t3code://${id}.artcraft.invalid/`;
    let installed = false;
    const source = vi.fn(async ({ action }: { action: string }) => {
      if (action === "editorInstall") installed = true;
      return installed ? { editionUrl, activeVersion: "1.0" } : {};
    });
    vi.stubGlobal("launcherPackages", { source, t3Supported: true });
    const library = await import("./library");
    const app = library.editors.find((entry) => entry.id === id)!;
    expect(app.url).toBe("");
    expect(library.canGet(app)).toBe(true);
    expect(library.isLocalBuild(app)).toBe(true);
    await library.acquire(app, "get");
    expect(source).toHaveBeenCalledWith({
      action: "editorInstall",
      id,
      authorized: true,
      requestId: expect.any(String),
    });
    expect(saved().installed[id].version).toBe("1.0");
    expect(library.activeEditor()).toBe(id);
    library.closeEditor(id);
    await library.acquire(app, "open");
    expect(library.activeEditor()).toBe(id);
    expect(
      source.mock.calls.filter(([request]) => request.action === "editorInstall"),
    ).toHaveLength(1);
  },
);

it("records an app installed by a mod without opening it or replacing user settings", async () => {
  const { saved, ensure } = setup();
  const { rememberNativeInstall, preferences, activeEditor } = await import("./library");
  rememberNativeInstall("dbeaver", "26.3");
  preferences("dbeaver", { schedule: "manual", mods: ["sql"] });
  rememberNativeInstall("dbeaver", "26.4");
  expect(saved().installed.dbeaver).toMatchObject({
    version: "26.4",
    schedule: "manual",
    mods: ["sql"],
  });
  expect(ensure).not.toHaveBeenCalled();
  expect(activeEditor()).toBeNull();
});

it("keeps the current download active when a mod finishes installing another app", async () => {
  const { ensure, saved } = setup();
  const library = await import("./library");
  const fig = library.editors.find((app) => app.id === "figcraft")!;
  const photo = library.editors.find((app) => app.id === "photocraft")!;
  const pending = Promise.withResolvers<{ url: string; version: string; checkedAt: number }>();
  ensure.mockReturnValueOnce(pending.promise);
  const download = library.acquire(fig, "get");
  library.rememberNativeInstall("dbeaver", "26.4");
  await library.acquire(fig, "open");
  expect(ensure).toHaveBeenCalledOnce();
  await library.acquire(photo, "open");
  pending.resolve({ url: "t3code://figcraft.artcraft.invalid/", version: "1", checkedAt: 1000 });
  await download;
  expect(library.activeEditor()).toBe("photocraft");
  expect(saved().installed.dbeaver.version).toBe("26.4");
  expect(saved().installed.figcraft.version).toBe("1");
});

it("offers theme matching only for the compatible local editor and remembers opt-out per app", async () => {
  const { saved } = setup();
  vi.stubGlobal("window", { location: { protocol: "t3code:" } });
  const library = await import("./library");
  const fig = library.editors.find((app) => app.id === "figcraft")!;
  const grid = library.editors.find((app) => app.id === "gridcraft")!;
  const tab = { app: fig, version: fig.web!.version, url: "t3code://figcraft.artcraft.invalid/" };
  expect(library.canMatchTheme(tab)).toBe(true);
  expect(library.canMatchTheme({ ...tab, url: "https://example.org/" })).toBe(false);
  expect(library.canMatchTheme({ ...tab, url: "t3code://gridcraft.artcraft.invalid/" })).toBe(
    false,
  );
  expect(library.canMatchTheme({ ...tab, version: "old" })).toBe(false);
  await library.acquire(fig, "get");
  await library.acquire(grid, "get");
  library.toggleMod(fig.id, "independent-theme", true);
  expect(saved().installed.figcraft.mods).toEqual(["original-tabs", "independent-theme"]);
  expect(saved().installed.gridcraft.mods).toEqual([]);
  library.toggleMod(fig.id, "independent-theme", false);
  expect(saved().installed.figcraft.mods).toEqual(["original-tabs"]);
});

it("inherits the Desktop theme preference while preserving explicit exceptions after restart", async () => {
  setup();
  const library = await import("./library");
  const fig = library.editors.find((app) => app.id === "figcraft")!;
  const grid = library.editors.find((app) => app.id === "gridcraft")!;
  await library.acquire(fig, "get");
  library.toggleMod(fig.id, "independent-theme", true);
  library.setEditorThemeDefault(false);
  await library.acquire(grid, "get");
  expect(library.editorMatchesTheme(grid.id)).toBe(false);
  library.setEditorThemeDefault(true);
  expect(library.editorMatchesTheme(fig.id)).toBe(false);
  expect(library.editorMatchesTheme(grid.id)).toBe(true);
  library.setEditorThemeDefault(false);
  library.toggleMod(fig.id, "independent-theme", false);
  vi.resetModules();
  const restarted = await import("./library");
  expect(restarted.editorMatchesTheme(fig.id)).toBe(true);
  expect(restarted.editorMatchesTheme(grid.id)).toBe(false);
  expect(restarted.editorMatchesTheme("t3")).toBe(true);
});

it("enables mentions only when explicitly requested during installation", async () => {
  const { saved } = setup();
  const library = await import("./library");
  const fig = library.editors.find((app) => app.id === "figcraft")!;
  const photo = library.editors.find((app) => app.id === "photocraft")!;
  const grid = library.editors.find((app) => app.id === "gridcraft")!;
  await library.acquire(fig, "get", "agent-mentions");
  await library.acquire(photo, "get");
  await library.acquire(grid, "get");
  expect(saved().installed.figcraft.mods).toEqual(["original-tabs", "agent-mentions"]);
  expect(saved().installed.photocraft.mods).toEqual([]);
  expect(saved().installed.gridcraft.mods).toEqual([]);
});

it("keeps a removed agent mentions choice off across checks, restarts and copies", async () => {
  const { saved } = setup();
  const record = { version: "0.0.1", checkedAt: 5, mods: [], schedule: "weekly" };
  localStorage.setItem(
    key,
    JSON.stringify({ installed: { photocraft: record }, pins: [], recent: [] }),
  );
  const library = await import("./library");
  const photo = library.editors.find((app) => app.id === "photocraft")!;
  await library.acquire(photo, "check");
  expect(saved().installed.photocraft.mods).toEqual([]);
  const seen: boolean[] = [];
  const stop = library.subscribeEditorMod("photocraft", "agent-mentions", (on) => seen.push(on));
  library.toggleMod("photocraft", "agent-mentions", true);
  library.toggleMod("photocraft", "agent-mentions", false);
  stop();
  expect(seen).toEqual([false, true, false]);
  vi.resetModules();
  const restarted = await import("./library");
  const after: boolean[] = [];
  restarted.subscribeEditorMod("photocraft", "agent-mentions", (on) => after.push(on))();
  expect(after).toEqual([false]);
});

it("keeps agent mentions off in a PhotoCraft copy before PhotoCraft has its own install", async () => {
  setup();
  const library = await import("./library");
  const fig = library.editors.find((app) => app.id === "figcraft")!;
  await library.acquire(fig, "get");
  const seen: boolean[] = [];
  library.subscribeEditorMod("photocraft", "agent-mentions", (on) => seen.push(on))();
  library.subscribeEditorMod("gridcraft", "agent-mentions", (on) => seen.push(on))();
  expect(seen).toEqual([false, false]);
});

it.each([
  ["a legacy empty list that already means launcher tabs", []],
  ["an explicit upstream choice", ["original-tabs"]],
  ["an opted-out theme", ["independent-theme"]],
  ["local agent mentions", ["agent-mentions", "unknown-mod"]],
])("keeps %s when FigCraft is checked again", async (_name, mods) => {
  const { saved, ensure } = setup();
  const record = { version: "0.0.1", checkedAt: 5, mods, schedule: "manual" };
  localStorage.setItem(
    key,
    JSON.stringify({ installed: { figcraft: record }, pins: [], recent: [] }),
  );
  const library = await import("./library");
  const fig = library.editors.find((app) => app.id === "figcraft")!;
  await library.acquire(fig, "check");
  expect(ensure).toHaveBeenCalledWith("figcraft", "now");
  expect(saved().installed.figcraft).toMatchObject({ version: "1", mods, schedule: "manual" });
});

it("lets FigCraft tabs be turned on and off again, and treats a removed copy as a fresh install", async () => {
  const { saved } = setup();
  const library = await import("./library");
  const fig = library.editors.find((app) => app.id === "figcraft")!;
  await library.acquire(fig, "get");
  expect(saved().installed.figcraft.mods).toEqual(["original-tabs"]);
  library.toggleMod(fig.id, "original-tabs", false);
  library.toggleMod(fig.id, "agent-mentions", false);
  expect(saved().installed.figcraft.mods).toEqual([]);
  library.toggleMod(fig.id, "original-tabs", true);
  expect(saved().installed.figcraft.mods).toEqual(["original-tabs"]);
  library.toggleMod(fig.id, "original-tabs", false);
  library.closeEditor(fig.id);
  await library.removeEditor(fig);
  expect(saved().installed.figcraft).toBeUndefined();
  await library.acquire(fig, "get");
  expect(saved().installed.figcraft.mods).toEqual(["original-tabs"]);
});

it("restores an installed editor after restart and skips uninstalled editors", async () => {
  const { ensure } = setup();
  const library = await import("./library");
  const fig = library.editors.find((app) => app.id === "figcraft")!;
  await library.acquire(fig, "get");
  vi.resetModules();
  const restored = await import("./library");
  expect(restored.activeEditor()).toBeNull();
  restored.restoreEditorTab("photocraft", false);
  expect(ensure).toHaveBeenCalledTimes(1);
  restored.restoreEditorTab(fig.id, true);
  await vi.waitFor(() => expect(restored.visibleChatEditor()).toBe(fig.id));
  expect(ensure).toHaveBeenCalledTimes(2);
  restored.restoreEditorTab(fig.id, false);
  expect(restored.activeEditor()).toBe(fig.id);
  expect(restored.visibleChatEditor()).toBeNull();
  expect(ensure).toHaveBeenCalledTimes(2);
});

it("retries a failed build chat write before attaching the tab", async () => {
  setup();
  const source = vi.fn().mockRejectedValueOnce(new Error("busy")).mockResolvedValue({});
  vi.stubGlobal("launcherPackages", { source });
  const library = await import("./library");
  library.startLocalApp("daymark");
  const app = library.liveTab("local:daymark")!.app;
  if (!library.isLocalApp(app)) throw new Error("Missing app");
  await library.attachBuildThread(app, "local:build");
  expect(source).toHaveBeenCalledTimes(2);
  expect(library.liveTab(app.id)?.buildThread).toBe("local:build");
  expect(library.liveTab(app.id)?.app).toMatchObject({ buildThread: "local:build" });
});

it.each([true, false])(
  "opens an app kept in another window (listed preview: %s)",
  async (hasPreview) => {
    setup();
    const app = { id: "daymark", name: "Daymark", draft: true, hasPreview };
    const source = vi.fn(async ({ action }: { action: string }) => {
      if (action === "localList") return { apps: [app] };
      if (action === "localOpenPreview") throw new Error("Missing app preview.");
      return { url: "about:blank#saved" };
    });
    vi.stubGlobal("launcherPackages", { source });
    const library = await import("./library");
    const [draft] = await library.readLocalApps();
    app.draft = false;
    await library.openLocalApp(draft!);
    expect(library.liveTab("local:daymark")).toMatchObject({
      app: { saved: true },
      url: "about:blank#saved",
    });
  },
);

it("does not reopen an unfinished app removed in another window", async () => {
  setup();
  const source = vi
    .fn()
    .mockResolvedValueOnce({ apps: [{ id: "daymark", name: "Daymark", draft: true }] })
    .mockResolvedValue({ apps: [] });
  vi.stubGlobal("launcherPackages", { source });
  const library = await import("./library");
  const [draft] = await library.readLocalApps();
  await library.openLocalApp(draft!);
  expect(library.liveTab("local:daymark")).toBeUndefined();
  expect(library.activeEditor()).toBeNull();
});

it("mounts an import only after persistence and recovers the stored chat after a lost reply", async () => {
  setup();
  const write = Promise.withResolvers<void>();
  const source = vi.fn(async ({ action }: { action: string }) => {
    if (action === "localStartBuild") {
      await write.promise;
      throw new Error("lost reply");
    }
    return { buildThread: "local:stored" };
  });
  vi.stubGlobal("launcherPackages", { source });
  const library = await import("./library");
  const opening = library.startImportedApp("daymark", "Daymark", "local:attempted");
  expect(library.liveTab("local:daymark")).toBeUndefined();
  write.resolve();
  await opening;
  expect(source).toHaveBeenCalledWith({ action: "localDraftState", id: "daymark" });
  expect(source).toHaveBeenLastCalledWith({ action: "localCheckImport", id: "daymark" });
  expect(library.liveTab("local:daymark")).toMatchObject({
    app: { buildThread: "local:stored" },
    buildThread: "local:stored",
  });
});

it("opens an import verified before the build chat write completed", async () => {
  setup();
  const source = vi.fn(async ({ action }: { action: string }) => {
    if (action === "localDraftState")
      return { buildThread: "local:import", reviewedUrl: "about:blank#verified" };
    if (action === "localOpenPreview") return { url: "about:blank#verified" };
    return {};
  });
  vi.stubGlobal("launcherPackages", { source });
  const library = await import("./library");
  await library.startImportedApp("daymark", "Daymark", "local:import");
  const tab = library.liveTab("local:daymark");
  expect(tab?.app).toMatchObject({ buildThread: "local:import", hasPreview: true });
  expect(tab?.buildThread).toBeUndefined();
  expect(tab?.url).toBe("about:blank#verified");
});

it("restores a saved local app by ID and keeps a neighboring draft mounted", async () => {
  setup();
  const apps = [
    { id: "draft", name: "Notes", draft: true },
    { id: "saved", name: "Notes", draft: false, buildThread: "local:original" },
  ];
  const source = vi.fn(async ({ action, id }: { action: string; id?: string }) =>
    action === "localList" ? { apps } : { url: "about:blank#" + id },
  );
  vi.stubGlobal("launcherPackages", { source });
  const library = await import("./library");
  const [draft] = await library.readLocalApps();
  await library.openLocalApp(draft!);
  expect(library.activeEditor()).toBe("local:draft");

  await library.restoreEditorTab("local:saved", true);
  expect(library.visibleChatEditor()).toBe("local:saved");
  const tab = library.liveTab("local:saved");
  expect(tab?.app).toMatchObject({ saved: true, buildThread: "local:original" });
  expect(tab?.buildThread).toBeUndefined();
  expect(source).toHaveBeenLastCalledWith({ action: "localOpen", id: "saved" });
  source.mockClear();
  await library.restoreEditorTab("local:draft", true);
  expect(library.visibleChatEditor()).toBe("local:draft");
  await library.restoreEditorTab("local:saved", false);
  expect(library.activeEditor()).toBe("local:saved");
  expect(library.visibleChatEditor()).toBeNull();
  expect(source).not.toHaveBeenCalled();

  library.closeEditor("local:draft");
  await library.restoreEditorTab("local:draft", true);
  expect(library.visibleChatEditor()).toBe("local:draft");
  expect(source.mock.calls).toEqual([[{ action: "localList" }]]);
});

it("does not revive a cancelled focus wish after an async local app restore completes", async () => {
  setup();
  const apps = [{ id: "saved", name: "Notes", draft: false }];
  const list = Promise.withResolvers<{ apps: typeof apps }>();
  const source = vi.fn(async ({ action, id }: { action: string; id?: string }) =>
    action === "localList" ? list.promise : { url: "about:blank#" + id },
  );
  vi.stubGlobal("launcherPackages", { source });
  const focus = await import("@agent-native/shell/workspaceAppFocus");
  const requestSpy = vi.spyOn(focus, "requestGuestFrameFocus");
  const library = await import("./library");
  const restoring = library.restoreEditorTab("local:saved", false);
  // Recorded once at start, before async lookup completes.
  expect(requestSpy).toHaveBeenCalledExactlyOnceWith("local:saved");
  requestSpy.mockClear();
  list.resolve({ apps });
  await restoring;
  expect(library.activeEditor()).toBe("local:saved");
  expect(library.visibleChatEditor()).toBeNull();
  // Completing the async restore must not create a second wish (which would revive a cancelled one).
  expect(requestSpy).not.toHaveBeenCalled();
});

it("skips a deleted local app and ignores a lookup after switching tabs", async () => {
  setup();
  const apps = [{ id: "saved", name: "Notes", draft: false }];
  const lookup = Promise.withResolvers<{ apps: typeof apps }>();
  const source = vi.fn().mockResolvedValueOnce({ apps }).mockReturnValueOnce(lookup.promise);
  vi.stubGlobal("launcherPackages", { source });
  const library = await import("./library");
  await library.restoreEditorTab("local:removed", true);
  expect(library.activeEditor()).toBeNull();

  const opening = library.restoreEditorTab("local:saved", true);
  library.startLocalApp("other");
  lookup.resolve({ apps });
  await opening;
  expect(library.visibleChatEditor()).toBe("local:other");
  expect(source).not.toHaveBeenCalledWith(expect.objectContaining({ action: "localOpen" }));
});

it("lets My Apps take over while an earlier Recent is still loading", async () => {
  setup();
  const apps = [
    { id: "first", name: "Notes", draft: false },
    { id: "second", name: "Notes", draft: false },
  ];
  const opening = Promise.withResolvers<{ url: string }>();
  const source = vi.fn(async ({ action, id }: { action: string; id?: string }) => {
    if (action === "localList") return { apps };
    return id === "second" ? opening.promise : { url: "about:blank#first" };
  });
  vi.stubGlobal("launcherPackages", { source });
  const library = await import("./library");
  const [, second] = await library.readLocalApps();
  const restoring = library.restoreEditorTab("local:first", true);
  const direct = library.openLocalApp(second!);
  await restoring;
  opening.resolve({ url: "about:blank#second" });
  await direct;
  expect(library.activeEditor()).toBe("local:second");
});

it("opens a downloaded editor immediately, including when its first mod triggered installation", async () => {
  const { ensure, saved } = setup();
  const library = await import("./library");
  const fig = library.editors.find((app) => app.id === "figcraft")!;
  const photo = library.editors.find((app) => app.id === "photocraft")!;
  await library.acquire(fig, "get");
  expect(library.activeEditor()).toBe("figcraft");
  library.setEditor(null);
  await library.acquire(photo, "get", "alignment-grid");
  expect(library.activeEditor()).toBe("photocraft");
  expect(saved().installed.photocraft.mods).toEqual(["alignment-grid"]);
  expect(ensure).toHaveBeenCalledTimes(2);
});

it("does not pull the user back after leaving a download or launch a website on Get", async () => {
  const { ensure, saved } = setup();
  const library = await import("./library");
  const fig = library.editors.find((app) => app.id === "figcraft")!;
  const hosted = library.editors.find((app) => app.id === "excalidraw")!;
  const pending = Promise.withResolvers<{ url: string; version: string; checkedAt: number }>();
  ensure.mockReturnValueOnce(pending.promise);
  const download = library.acquire(fig, "get");
  library.setEditor(null);
  pending.resolve({ url: "t3code://figcraft.artcraft.invalid/", version: "1", checkedAt: 1000 });
  await download;
  expect(saved().installed.figcraft.version).toBe("1");
  expect(library.activeEditor()).toBeNull();
  await library.acquire(hosted, "get");
  expect(library.activeEditor()).toBeNull();
  expect(saved().installed.excalidraw).toBeUndefined();
  expect(ensure).toHaveBeenCalledOnce();
});

it("never installs a bookmark: Get is a no-op without a package, native app or source checkout", async () => {
  const { ensure, saved } = setup();
  const source = vi.fn(async () => ({ version: "web" }));
  vi.stubGlobal("launcherPackages", { source, ensure, t3Supported: true });
  const library = await import("./library");
  const byId = (id: string) => library.editors.find((app) => app.id === id)!;
  for (const id of ["worldmonitor", "markmap", "fontcraft", "skyline"]) {
    expect(library.canGet(byId(id))).toBe(false);
    await library.acquire(byId(id), "get");
  }
  for (const id of [
    "excalidraw",
    "squoosh",
    "super-productivity",
    "figcraft",
    "t3",
    "hyperframes",
  ]) {
    expect(library.canGet(byId(id))).toBe(true);
  }
  expect(source).not.toHaveBeenCalled();
  expect(ensure).not.toHaveBeenCalled();
  expect(saved().installed ?? {}).toEqual({});
});

it.each(["excalidraw", "squoosh", "super-productivity"])(
  "gets %s by building its editable local edition and opens only that edition",
  async (id) => {
    const { saved } = setup();
    const editionUrl = `t3code://${id}.artcraft.invalid/`;
    const replies: Array<Record<string, unknown>> = [
      { setupIssue: "cancelled" },
      { setupIssue: "failed" },
      {},
      { editionUrl, activeVersion: "1.0.0" },
    ];
    // No release build ships here, so the local edition exists only after its build.
    let ready = false;
    const source = vi.fn(async ({ action }: { action: string }) => {
      if (action === "editorInstall") {
        const reply = replies.shift()!;
        ready ||= "editionUrl" in reply;
        return reply;
      }
      return { prepared: ready, version: "1.0.0", saved: ready, ...(ready && { editionUrl }) };
    });
    vi.stubGlobal("launcherPackages", { source });
    const library = await import("./library");
    const app = library.editors.find((entry) => entry.id === id)!;
    for (let attempt = 0; attempt < 3; attempt++) {
      await library.acquire(app, "get");
      expect(library.activeEditor()).toBeNull();
      expect(saved().installed?.[id]).toBeUndefined();
    }
    expect(source).not.toHaveBeenCalledWith(expect.objectContaining({ action: "open" }));
    await library.acquire(app, "get");
    expect(source).toHaveBeenCalledWith({
      action: "editorInstall",
      id,
      authorized: true,
      requestId: expect.any(String),
    });
    expect(source).not.toHaveBeenCalledWith(expect.objectContaining({ action: "editorPrepare" }));
    expect(library.activeEditor()).toBe(id);
    expect(library.liveTab(id)?.url).toBe(editionUrl);
    expect(saved().installed[id]).toMatchObject({ version: "1.0.0", mods: [] });
  },
);

it.each([
  ["preflight", "Not enough free space to set up Excalidraw. Free at least 11 GB and try again."],
  [
    "mid-build",
    "Stopped building Excalidraw because the disk is almost full. Your current version and edits are unchanged. Free up space and try again.",
  ],
  [
    "dependency install",
    "yarn failed: ENOSPC: no space left on device, mkdir /private/build/node_modules",
  ],
  ["toolchain setup", "rustup download failed: no space left on device"],
])("reports a %s disk guard to the Get tool without revealing build output", async (_, detail) => {
  const { saved } = setup();
  const source = vi.fn(async ({ action }: { action: string }) => {
    if (action !== "editorInstall") return {};
    return { setupIssue: "failed", setupError: detail };
  });
  vi.stubGlobal("launcherPackages", { source });
  const library = await import("./library");
  expect(await library.acquireById("excalidraw", "get")).toEqual({
    status: "failed",
    detail: "There is insufficient storage. Do not delete personal files.",
  });
  expect(saved().installed?.excalidraw).toBeUndefined();
  expect(library.activeEditor()).toBeNull();
});

it.each(["excalidraw", "squoosh"])(
  "never reports a Get of %s opened on its public website",
  async (id) => {
    for (const status of [
      // The edition never built: the status answers with no edition.
      async () => ({ prepared: true, version: "1.0.0", saved: false }),
      // The status itself fails.
      async () => {
        throw new Error("status unavailable");
      },
    ]) {
      vi.resetModules();
      const { saved } = setup();
      const source = vi.fn(async ({ action }: { action: string }) =>
        action === "editorStatus"
          ? status()
          : action === "editorInstall" || action === "editorPrepare"
            ? { workspace: "/workspace/" + id }
            : {},
      );
      vi.stubGlobal("launcherPackages", { source });
      const library = await import("./library");
      const result = await library.acquireById(id, "get");
      expect(result.status).not.toBe("opened");
      expect(library.activeEditor()).toBeNull();
      expect(JSON.stringify(saved().installed ?? {})).not.toMatch(/excalidraw\.com|squoosh\.app/);
    }
  },
);

it("does not open a hosted editor's website when its edition status cannot be read", async () => {
  const { saved } = setup();
  const source = vi.fn(async ({ action }: { action: string }) => {
    if (action === "editorStatus") throw new Error("status unavailable");
    return {};
  });
  vi.stubGlobal("launcherPackages", { source });
  const library = await import("./library");
  const app = library.editors.find((entry) => entry.id === "excalidraw")!;
  await library.acquire(app, "open");
  expect(library.activeEditor()).toBeNull();
  expect(saved().installed?.excalidraw).toBeUndefined();
});

it("keeps open documents on one release until close, including manual checks and mod installs", async () => {
  const { ensure, remove, saved, appOpened } = setup();
  const library = await import("./library");
  const editor = library.editors.find((app) => app.id === "figcraft")!;
  await library.acquire(editor, "open");
  expect(ensure).toHaveBeenCalledExactlyOnceWith("figcraft", "weekly");
  library.preferences(editor.id, { schedule: "daily" });
  library.setEditor(null);
  await library.acquire(editor, "check");
  await library.acquire(editor, "get", "alignment-grid");
  expect(library.activeEditor()).toBeNull();
  await library.acquire(editor, "open");
  expect(library.activeEditor()).toBe(editor.id);
  expect(ensure).toHaveBeenCalledTimes(1);
  expect(saved().installed.figcraft.mods).toEqual(["original-tabs", "alignment-grid"]);
  library.closeEditor(editor.id);
  await library.acquire(editor, "check");
  expect(ensure).toHaveBeenLastCalledWith("figcraft", "now");
  expect(appOpened.mock.calls).toEqual([["figcraft"], ["figcraft"]]);
  await library.acquire(editor, "open");
  expect(ensure).toHaveBeenLastCalledWith("figcraft", "open");
  library.closeEditor(editor.id);
  library.preferences(editor.id, { schedule: "manual" });
  await library.acquire(editor, "open");
  expect(ensure).toHaveBeenLastCalledWith("figcraft", "manual");
  expect(appOpened).toHaveBeenCalledTimes(4);
  expect(saved().installed.figcraft.mods).toEqual(["original-tabs", "alignment-grid"]);
  library.closeEditor(editor.id);
  await library.removeEditor(editor);
  expect(remove).toHaveBeenCalledExactlyOnceWith("figcraft");
  expect(saved().installed.figcraft).toBeUndefined();
});

it("separates websites, downloads and source links, and does no work on a dormant library", async () => {
  const { ensure, remove, saved } = setup();
  const library = await import("./library");
  expect(new Set(library.editors.map((app) => app.id)).size).toBe(library.editors.length);
  for (const app of library.editors) {
    if (app.web) {
      expect(library.localPackage(app)).toBe(true);
      expect(library.canLaunch(app)).toBe(true);
      continue;
    }
    if (app.id === "t3") continue;
    expect(library.localPackage(app)).toBe(false);
    if (app.id === "worldmonitor" || app.id === "drawdb") {
      expect(app.url).toBe(
        app.id === "drawdb"
          ? "https://www.drawdb.app/editor"
          : "https://www.worldmonitor.app/dashboard",
      );
      expect(library.canLaunch(app)).toBe(false);
      await library.acquire(app, "open");
      expect(library.activeEditor()).toBeNull();
      expect(saved().installed?.[app.id]).toBeUndefined();
      continue;
    }
    expect(library.canLaunch(app)).toBe(Boolean(app.url));
    await library.acquire(app, "open");
    expect(library.activeEditor()).toBe(app.url ? app.id : null);
    if (app.url) {
      expect(new URL(app.url).protocol).toBe("https:");
      expect(saved().installed[app.id]).toBeUndefined();
      library.closeEditor(app.id);
      await library.removeEditor(app);
    }
  }
  expect(ensure).not.toHaveBeenCalled();
  expect(remove).not.toHaveBeenCalled();
});

it("keeps the installed receipt and skips removal during a package update", async () => {
  const { ensure, remove, saved } = setup();
  vi.stubGlobal("window", new EventTarget());
  const pending = Promise.withResolvers<Awaited<ReturnType<typeof ensure>>>();
  ensure.mockReturnValueOnce(pending.promise);
  const status = vi.fn();
  vi.stubGlobal("launcherPackages", { ensure, remove, status });
  const library = await import("./library");
  const app = library.editors.find((a) => a.id === "figcraft")!;
  library.rememberNativeInstall(app.id, "1");
  const before = saved();
  const update = library.applyPackageChange(app, new AbortController().signal);
  try {
    expect(ensure).toHaveBeenCalledOnce();
    expect(await library.removeEditor(app)).toBe(false);
    expect(remove).not.toHaveBeenCalled();
    expect(saved()).toEqual(before);
  } finally {
    const version = app.web!.version;
    status.mockResolvedValue({ version });
    pending.resolve({ url: "t3code://figcraft.artcraft.invalid/", version, checkedAt: 1000 });
    await update;
  }
  expect(saved().installed[app.id].version).toBe(app.web!.version);
  expect(await library.removeEditor(app)).toBe(true);
  expect(remove).toHaveBeenCalledExactlyOnceWith(app.id);
  expect(saved().installed[app.id]).toBeUndefined();
});

it("never restores an open, changed, missing or failed archive over saved state", async () => {
  const { ensure, remove, saved } = setup();
  const status = vi.fn(async () => ({
    version: "1",
    canRollback: true,
    previousVersion: "0.19.0",
  }));
  const rollback = vi.fn().mockRejectedValue(new Error("Corrupt archive"));
  vi.stubGlobal("launcherPackages", { ensure, remove, status, rollback });
  const library = await import("./library");
  const app = library.editors.find((a) => a.id === "figcraft")!;
  await library.acquire(app, "get", "alignment-grid");
  const before = saved();
  await library.applyPackageChange(app, new AbortController().signal, { version: "0.19.0" });
  library.closeEditor(app.id);
  await library.applyPackageChange(app, new AbortController().signal, { version: "0.18.0" });
  status.mockResolvedValueOnce({ version: "1", canRollback: false, previousVersion: "0.19.0" });
  await library.applyPackageChange(app, new AbortController().signal, { version: "0.19.0" });
  expect(rollback).not.toHaveBeenCalled();
  await library.applyPackageChange(app, new AbortController().signal, { version: "0.19.0" });
  expect(rollback).toHaveBeenCalledExactlyOnceWith(app.id, "0.19.0");
  rollback.mockImplementationOnce(async () => {
    status.mockRejectedValueOnce(new Error("Readback interrupted"));
    return { version: "0.19.0", checkedAt: 1000 };
  });
  const interrupted = await library.applyPackageChange(app, new AbortController().signal, {
    version: "0.19.0",
  });
  expect(interrupted.status).toBe("failed");
  expect(rollback).toHaveBeenCalledTimes(2);
  expect(saved()).toEqual(before);
  await library.acquire(app, "open");
  expect(library.activeEditor()).toBe(app.id);
});

it("protects an open PhotoCraft copy and supports older desktops without rollback", async () => {
  setup();
  const library = await import("./library");
  const app = library.editors.find((a) => a.id === "photocraft")!;
  const copy = {
    app: { ...app, id: "photo-copy-3" },
    version: "0.24.6",
    url: "t3code://photocraft.artcraft.invalid/",
    photo: new File(["a"], "a.png"),
  };
  expect(library.packageTab([copy], app.id)).toBe(copy);
  expect(library.packageTab([copy], "figcraft")).toBeUndefined();
  expect((await library.packageHistory(app))?.previousVersion).toBeUndefined();
});

it("requires the confirmed source build and keeps preferences when restoring it with the package", async () => {
  const { ensure, remove, saved } = setup();
  const history = {
    version: "1",
    previousVersion: "0.19.0",
    canRollback: true,
    sourceVersion: "1",
  };
  const status = vi.fn().mockResolvedValue(history);
  const rollback = vi.fn().mockImplementation(async () => {
    status.mockResolvedValue({ version: "0.19.0", sourceVersion: "0.19.0", canRollback: false });
    return { url: "t3code://figcraft.artcraft.invalid/", version: "0.19.0", checkedAt: 1000 };
  });
  vi.stubGlobal("launcherPackages", { ensure, remove, status, rollback });
  const library = await import("./library");
  const app = library.editors.find(({ id }) => id === "figcraft")!;
  await library.acquire(app, "check", "alignment-grid");
  const before = saved();
  await library.applyPackageChange(app, new AbortController().signal, { version: "0.19.0" });
  status.mockResolvedValueOnce({ ...history, sourceVersion: "0.19.0" });
  await library.applyPackageChange(app, new AbortController().signal, {
    version: "0.19.0",
    sourceVersion: "1",
  });
  expect(rollback).not.toHaveBeenCalled();
  expect(saved()).toEqual(before);
  await library.applyPackageChange(app, new AbortController().signal, {
    version: "0.19.0",
    sourceVersion: "1",
  });
  expect(rollback).toHaveBeenCalledExactlyOnceWith(app.id, "0.19.0");
  expect(saved().installed.figcraft).toEqual({ ...before.installed.figcraft, version: "0.19.0" });
});

it("rejects stale or self-referential package history, including when confirming a previously valid restore", async () => {
  const { ensure, remove, saved } = setup();
  const status = vi.fn();
  const rollback = vi.fn();
  vi.stubGlobal("launcherPackages", { ensure, remove, status, rollback });
  const library = await import("./library");
  const app = library.editors.find((editor) => editor.id === "photocraft")!;
  ensure.mockResolvedValueOnce({
    url: "t3code://photocraft.artcraft.invalid/",
    version: "0.24.5",
    checkedAt: 1000,
  });
  await library.acquire(app, "open");
  library.closeEditor(app.id);
  const before = saved();
  status.mockResolvedValue({ version: "0.24.5", canRollback: true, previousVersion: "0.24.4" });
  expect((await library.packageHistory(app))?.previousVersion).toBe("0.24.4");
  for (const history of [
    { version: "0.24.6", previousVersion: "0.24.5" },
    { version: "0.24.5", previousVersion: "0.24.5" },
    { version: "0.24.6", previousVersion: "0.24.4" },
    { previousVersion: "0.24.4" },
    { version: "0.24.5", previousVersion: " " },
  ]) {
    status.mockResolvedValue({ ...history, canRollback: true });
    expect((await library.packageHistory(app))?.previousVersion).toBeUndefined();
    await library.applyPackageChange(app, new AbortController().signal, {
      version: history.previousVersion,
    });
  }
  expect(rollback).not.toHaveBeenCalled();
  expect(saved()).toEqual(before);
});

it("ignores a delayed recovery after a manual check reinstalls the same release", async () => {
  const { ensure, remove, saved } = setup();
  const pending = Promise.withResolvers<{
    version: string;
    canRollback: boolean;
    skippedSha256: string;
  }>();
  vi.stubGlobal("launcherPackages", {
    ensure,
    remove,
    status: () => pending.promise,
    rollback: vi.fn(),
  });
  const library = await import("./library");
  const app = library.editors.find(({ id }) => id === "figcraft")!;
  await library.acquire(app, "check");
  const history = library.packageHistory(app);
  ensure.mockResolvedValueOnce({
    url: "t3code://figcraft.artcraft.invalid/",
    version: "1",
    checkedAt: 2000,
  });
  await library.acquire(app, "check");
  pending.resolve({ version: "0.19.0", canRollback: false, skippedSha256: "a".repeat(64) });
  expect(await history).toBeUndefined();
  expect(saved().installed.figcraft).toMatchObject({ version: "1", checkedAt: 2000 });
});

it("skips a rebuilt package of a restored-from version during scheduled checks", async () => {
  const { ensure, remove } = setup();
  const status = vi.fn();
  vi.stubGlobal("launcherPackages", { ensure, remove, status, rollback: vi.fn() });
  const library = await import("./library");
  const editor = library.editors.find((app) => app.id === "figcraft")!;
  await library.acquire(editor, "open");
  library.preferences(editor.id, { schedule: "daily" });
  status.mockResolvedValueOnce({
    version: "1",
    canRollback: false,
    skippedSha256: "b".repeat(64),
    skippedVersion: editor.web!.version,
  });
  library.closeEditor(editor.id);
  await Promise.resolve();
  await Promise.resolve();
  expect(status).toHaveBeenCalledWith("figcraft");
  expect(ensure).toHaveBeenCalledTimes(1);
});

it.each(["figcraft", "photocraft", "filmcraft", "lightcraft"] as const)(
  "verifies the active sha256 on same-version updates for %s and stops when skipped or unchanged",
  async (id) => {
    const { ensure, remove, saved } = setup();
    const oldSha = "0".repeat(64);
    let currentStatus: {
      version: string;
      sha256: string;
      canRollback: boolean;
      skippedSha256?: string;
    };
    vi.stubGlobal("launcherPackages", {
      ensure,
      remove,
      status: async () => currentStatus,
      rollback: vi.fn(),
    });
    const library = await import("./library");
    const app = library.editors.find((entry) => entry.id === id)!;
    const ver = app.web!.version;
    const newSha = app.web!.sha256;
    currentStatus = { version: ver, sha256: oldSha, canRollback: false };
    ensure.mockResolvedValue({
      url: `t3code://${id}.artcraft.invalid/`,
      version: ver,
      checkedAt: 1000,
    });
    await library.acquire(app, "open");
    library.preferences(id, { schedule: "manual" });
    library.closeEditor(id);

    // 1. Automatic upgrade skipped by mod conflict (same version, old sha256, skippedSha256 set) -> busy/blocked.
    currentStatus = { version: ver, sha256: oldSha, canRollback: false, skippedSha256: newSha };
    const blocked = await library.applyPackageChange(app, new AbortController().signal);
    expect(blocked.status).toBe("busy");
    expect(saved().installed[id]).toMatchObject({ version: ver, checkedAt: 1000 });

    // 2. Unchanged sha256 without skip -> failed, never recorded as verified.
    currentStatus = { version: ver, sha256: oldSha, canRollback: false };
    const unchanged = await library.applyPackageChange(app, new AbortController().signal);
    expect(unchanged.status).toBe("failed");
    expect(saved().installed[id]).toMatchObject({ version: ver, checkedAt: 1000 });

    // 3. Matching new sha256 -> verified and timestamp updated.
    ensure.mockResolvedValueOnce({
      url: `t3code://${id}.artcraft.invalid/`,
      version: ver,
      checkedAt: 2000,
    });
    currentStatus = { version: ver, sha256: newSha, canRollback: false };
    const ok = await library.applyPackageChange(app, new AbortController().signal);
    expect(ok).toMatchObject({ status: "ok", version: ver, installed: true });
    expect(saved().installed[id]).toMatchObject({ version: ver, checkedAt: 2000 });
  },
);

it("offers and verifies same-version rollback by sha256 while still rejecting self-referential digests", async () => {
  const { ensure, remove, saved } = setup();
  const oldSha = "1".repeat(64);
  const newSha = "2".repeat(64);
  let currentStatus: {
    version: string;
    sha256?: string;
    previousVersion?: string;
    previousSha256?: string;
    canRollback: boolean;
    skippedSha256?: string;
  };
  const rollback = vi.fn();
  vi.stubGlobal("launcherPackages", {
    ensure,
    remove,
    status: async () => currentStatus,
    rollback,
  });
  const library = await import("./library");
  const app = library.editors.find((entry) => entry.id === "lightcraft")!;
  const ver = app.web!.version;
  ensure.mockResolvedValue({
    url: "t3code://lightcraft.artcraft.invalid/",
    version: ver,
    checkedAt: 1000,
  });
  await library.acquire(app, "open");
  library.closeEditor(app.id);

  // Self-referential same-version + same-sha256 stays rejected.
  currentStatus = {
    version: ver,
    sha256: newSha,
    previousVersion: ver,
    previousSha256: newSha,
    canRollback: true,
  };
  expect((await library.packageHistory(app))?.previousVersion).toBeUndefined();

  // Distinct sha256 under the same version is restorable.
  currentStatus = {
    version: ver,
    sha256: newSha,
    previousVersion: ver,
    previousSha256: oldSha,
    canRollback: true,
  };
  expect(await library.packageHistory(app)).toMatchObject({
    version: ver,
    previousVersion: ver,
    previousSha256: oldSha,
  });

  // Restore fails if the active sha256 did not actually switch to previousSha256.
  rollback.mockResolvedValueOnce({
    url: "t3code://lightcraft.artcraft.invalid/",
    version: ver,
    checkedAt: 1000,
  });
  const unchanged = await library.applyPackageChange(app, new AbortController().signal, {
    version: ver,
    sha256: oldSha,
  });
  expect(unchanged.status).toBe("failed");
  expect(rollback).toHaveBeenCalledExactlyOnceWith(app.id, ver, oldSha);

  // Restore succeeds once status confirms oldSha is active.
  rollback.mockImplementationOnce(async () => {
    currentStatus = {
      version: ver,
      sha256: oldSha,
      canRollback: false,
      skippedSha256: newSha,
    };
    return { url: "t3code://lightcraft.artcraft.invalid/", version: ver, checkedAt: 1000 };
  });
  const ok = await library.applyPackageChange(app, new AbortController().signal, {
    version: ver,
    sha256: oldSha,
  });
  expect(ok).toMatchObject({ status: "ok", version: ver, installed: true });
  expect(saved().installed.lightcraft).toMatchObject({ version: ver, checkedAt: 1000 });
});

it("repairs damaged scheduled attempt storage and keeps the throttle across ordinary opens and restarts", async () => {
  const attemptKey = "agent-native:launcher-update-attempt:v1";
  const { ensure, remove } = setup();
  const status = vi.fn();
  const rollback = vi.fn();
  vi.stubGlobal("launcherPackages", { ensure, remove, status, rollback });
  const now = Date.UTC(2026, 11, 24, 12);
  using _clock = vi.spyOn(Date, "now").mockReturnValue(now);

  // Corrupt the stored attempt record before any scheduled check runs.
  localStorage.setItem(attemptKey, "{corrupt");

  let library = await import("./library");
  const app = library.editors.find((entry) => entry.id === "figcraft")!;
  const ver = app.web!.version;
  const oldSha = "0".repeat(64);
  ensure.mockResolvedValue({
    url: "t3code://figcraft.artcraft.invalid/",
    version: ver,
    checkedAt: 1000,
  });
  status.mockResolvedValue({ version: ver, sha256: oldSha, canRollback: false });
  await library.acquire(app, "open");
  library.preferences(app.id, { schedule: "daily" });

  // Closing runs a scheduled check that fails (no AI / backgroundAction unavailable in node test),
  // repairing the broken storage record with a valid attempt entry.
  library.closeEditor(app.id);
  await vi.waitFor(() => {
    const parsed = JSON.parse(localStorage.getItem(attemptKey) ?? "null");
    expect(parsed?.figcraft).toEqual({ sha256: app.web!.sha256, at: now });
  });

  // Ordinary reopen + close and no-op schedule preference must not clear the attempt time.
  const statusAfterFailure = status.mock.calls.length;
  await library.acquire(app, "open");
  library.preferences(app.id, { schedule: "daily" });
  library.closeEditor(app.id);
  await Promise.resolve();
  expect(status).toHaveBeenCalledTimes(statusAfterFailure);
  expect(JSON.parse(localStorage.getItem(attemptKey) ?? "null")?.figcraft).toEqual({
    sha256: app.web!.sha256,
    at: now,
  });

  // After a restart (fresh module state), the repaired record still throttles retries.
  vi.resetModules();
  library = await import("./library");
  const reloadedApp = library.editors.find((entry) => entry.id === "figcraft")!;
  await library.acquire(reloadedApp, "open");
  library.closeEditor(reloadedApp.id);
  await Promise.resolve();
  expect(status).toHaveBeenCalledTimes(statusAfterFailure);

  // Changing the schedule clears the stored attempt time.
  library.preferences(reloadedApp.id, { schedule: "weekly" });
  expect(JSON.parse(localStorage.getItem(attemptKey) ?? "{}").figcraft).toBeUndefined();
});

it("strips known launcher IPC and package wrappers while preserving details and fallbacks", async () => {
  setup();
  const { formatLauncherError } = await import("./library");
  const fallback = "Could not open this app. Try again.";

  expect(
    formatLauncherError(
      new Error(
        "Error invoking remote method 'desktop:launcher-ensure': LauncherPackageError: Could not merge saved FigCraft changes with the update. Check for conflicts. Your current edition is still active; update or roll back your edits in Mods, then try again.",
      ),
      fallback,
    ),
  ).toBe(
    "Could not merge saved FigCraft changes with the update. Check for conflicts. Your current edition is still active; update or roll back your edits in Mods, then try again.",
  );

  expect(
    formatLauncherError(
      new Error(
        "Error invoking remote method 'desktop:launcher-ensure': Error: Download timed out",
      ),
      fallback,
    ),
  ).toBe("Download timed out");

  expect(
    formatLauncherError(
      new Error("Error invoking remote method 'desktop:other-channel': Internal detail"),
      fallback,
    ),
  ).toBe("Error invoking remote method 'desktop:other-channel': Internal detail");

  expect(formatLauncherError(new Error("   "), fallback)).toBe(fallback);
  expect(formatLauncherError("unexpected", fallback)).toBe(fallback);
});

it("shows host detail only for T3's own scrubbed start failures", async () => {
  setup();
  const { formatLauncherError, splitLauncherError } = await import("./launcherError");
  const wrapped = (message: string) =>
    formatLauncherError(
      new Error(`Error invoking remote method 'desktop:launcher-ensure': Error: ${message}`),
      "fallback",
    );

  expect(
    splitLauncherError(
      wrapped("T3 stopped before it finished starting.\n\nDetails:\nexit code 78\nlock held"),
    ),
  ).toEqual({
    summary: "T3 stopped before it finished starting.",
    detail: "exit code 78\nlock held",
  });
  expect(splitLauncherError("T3 took too long to start.")).toEqual({
    summary: "T3 took too long to start.",
    detail: "",
  });
  // Any other native error keeps its whole text as the summary and never grows a detail block.
  const other = "Could not open this app.\n\nDetails:\n/Users/someone/secret.log";
  expect(splitLauncherError(other)).toEqual({ summary: other, detail: "" });
});

it.each([
  ["excalidraw", "0.18.1"],
  ["squoosh", "2.0.0-e8d35e0"],
])("keeps %s on its hosted fallback until a managed edition is active", async (id, version) => {
  const store = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, value: string) => store.set(k, value),
  });
  let editionUrl: string | undefined;
  const source = vi.fn(async () => ({
    prepared: Boolean(editionUrl),
    saved: Boolean(editionUrl),
    canRollback: Boolean(editionUrl),
    preview: false,
    previewing: false,
    version,
    ...(editionUrl ? { editionUrl, activeVersion: version } : {}),
  }));
  vi.stubGlobal("launcherPackages", {
    ensure: vi.fn(),
    remove: vi.fn(),
    source,
  });

  const library = await import("./library");
  const editor = library.editors.find((app) => app.id === id)!;

  // Without a local edition, the app opens its hosted website fallback.
  await library.acquire(editor, "open");
  expect(library.useLibrary).toBeDefined();
  expect(library.activeEditor()).toBe(id);
  expect(library.isAppInstalled(id)).toBe(false);

  // An open tab is not an install. Cold reopen can discover a saved local edition.
  library.setTabEdition(id, `t3code://${id}.artcraft.invalid/`, version);
  expect(library.isAppInstalled(id)).toBe(false);
  library.closeEditor(id);

  editionUrl = `t3code://${id}.artcraft.invalid/`;
  await library.acquire(editor, "open");
  expect(library.activeEditor()).toBe(id);
  expect(JSON.parse(store.get(key) ?? "{}").installed[id]!.version).toBe(version);
});

it.each(["excalidraw", "squoosh"])(
  "opens the edition installed while the first %s mod picker was open",
  async (id) => {
    const { saved } = setup();
    let installed = false;
    const source = vi.fn(async () =>
      installed ? { editionUrl: `t3code://${id}.artcraft.invalid/`, activeVersion: "1.0" } : {},
    );
    vi.stubGlobal("launcherPackages", { source });
    const library = await import("./library");
    const app = library.editors.find((entry) => entry.id === id)!;
    const choice = Promise.withResolvers<void>();
    const opening = library.acquire(app, "open", undefined, false, () => choice.promise);
    await expect(
      library.acquireForMod(app, new AbortController().signal, { authorized: true }),
    ).resolves.toBe(true);
    expect(library.activeEditor()).toBeNull();

    installed = true;
    library.noteModChanges([{ appId: id, id: "first-mod" }]);
    choice.resolve();
    await opening;
    expect(library.activeEditor()).toBe(id);
    expect(saved().installed[id].version).toBe("1.0");
    // Squoosh's Get checks for its release build first. Excalidraw has none.
    expect(source.mock.calls).toEqual([
      ...(id === "squoosh" ? [[{ action: "editorStock", id }]] : []),
      [{ action: "editorStatus", id }],
    ]);
  },
);

it("opens one Studio tab, keeps it on tab switches and closes only its own runtime", async () => {
  const { saved, ensure } = setup();
  const source = vi.fn(async () => ({ version: "0.10.42" }));
  vi.stubGlobal("launcherPackages", { source, t3Supported: true });
  const library = await import("./library");
  const studio = library.editors.find((app) => app.id === "hyperframes")!;
  expect(studio).toBeDefined();
  await library.acquire(studio, "get");
  expect(library.activeEditor()).toBe(studio.id);
  expect(saved().installed.hyperframes.version).toBe("0.10.42");
  library.setEditor(null);
  await library.acquire(studio, "open");
  expect(source.mock.calls).toEqual([[{ action: "open", id: studio.id }]]);
  library.closeEditor(studio.id);
  expect(source).toHaveBeenLastCalledWith({ action: "close", id: studio.id, force: true });
  await library.removeEditor(studio);
  expect(source).toHaveBeenLastCalledWith({ action: "studioRemove" });
  expect(ensure).not.toHaveBeenCalled();
});

it.each(["memos", "syncthing", "openclaw"])(
  "offers Get for local web app %s on supported Macs while keeping prompt editing closed",
  async (id) => {
    setup();
    const { isLocalWebEditable } = await import("@t3tools/shared/localWebApps");
    const source = vi.fn(async () => ({ version: "1" }));
    vi.stubGlobal("launcherPackages", { source, t3Supported: false, macToolsSupported: true });
    const library = await import("./library");
    const app = library.editors.find((entry) => entry.id === id)!;
    expect(app).toBeDefined();
    expect(library.isAppTab(app.id)).toBe(true);
    expect(library.canLaunch(app)).toBe(true);
    expect(library.canGet(app)).toBe(true);
    expect(isLocalWebEditable(app.id)).toBe(false);
    await library.acquire(app, "get");
    expect(source.mock.calls).toEqual([[{ action: "open", id }]]);
    library.closeEditor(app.id);
    expect(source).toHaveBeenLastCalledWith({ action: "close", id, force: true });
    await library.removeEditor(app);
    expect(source).toHaveBeenLastCalledWith({ action: "localWebRemove", id });
  },
);

it("offers Code OSS Get on supported Macs and cancels open cleanly when the project picker is dismissed", async () => {
  setup();
  const { isLocalWebEditable } = await import("@t3tools/shared/localWebApps");
  const source = vi.fn(async () => ({ cancelled: true }));
  vi.stubGlobal("launcherPackages", { source, t3Supported: false, macToolsSupported: true });
  const library = await import("./library");
  const code = library.editors.find((app) => app.id === "code-server")!;
  expect(code).toBeDefined();
  expect(library.isAppTab(code.id)).toBe(true);
  expect(library.canLaunch(code)).toBe(true);
  expect(library.canGet(code)).toBe(true);
  expect(isLocalWebEditable(code.id)).toBe(false);
  await library.acquire(code, "get");
  expect(source.mock.calls).toEqual([[{ action: "open", id: "code-server" }]]);
  expect(library.activeEditor()).toBeNull();
});

it("lists Open WebUI as an installable local web app through the shared runner", async () => {
  setup();
  const { isLocalWebEditable } = await import("@t3tools/shared/localWebApps");
  const source = vi.fn(async ({ action }: { action: string }) =>
    action === "close" ? { closed: true } : { version: "0.14.0" },
  );
  vi.stubGlobal("launcherPackages", { source, t3Supported: false, macToolsSupported: true });
  const library = await import("./library");
  const app = library.editors.find((entry) => entry.id === "open-webui")!;
  expect(app.name).toBe("Open WebUI");
  expect(library.isAppTab(app.id)).toBe(true);
  expect(library.canLaunch(app)).toBe(true);
  expect(library.canGet(app)).toBe(true);
  expect(isLocalWebEditable(app.id)).toBe(false);
  await library.acquire(app, "get");
  expect(source.mock.calls).toEqual([[{ action: "open", id: "open-webui" }]]);
  await library.removeEditor(app);
  expect(source).toHaveBeenLastCalledWith({ action: "localWebRemove", id: "open-webui" });
});

it("lists ComfyUI as an Apple silicon only local web app with Get matching platform support", async () => {
  setup();
  const { isLocalWebEditable } = await import("@t3tools/shared/localWebApps");
  const source = vi.fn(async ({ action }: { action: string }) =>
    action === "close" ? { closed: true } : { version: "0.49.0" },
  );
  vi.stubGlobal("launcherPackages", { source, t3Supported: true, macToolsSupported: true });
  const library = await import("./library");
  const app = library.editors.find((entry) => entry.id === "comfyui")!;
  expect(app.name).toBe("ComfyUI");
  expect(library.isAppTab(app.id)).toBe(true);
  expect(library.canLaunch(app)).toBe(true);
  expect(library.canGet(app)).toBe(true);
  expect(isLocalWebEditable(app.id)).toBe(false);
  await library.acquire(app, "get");
  expect(source.mock.calls).toEqual([[{ action: "open", id: "comfyui" }]]);
  await library.removeEditor(app);
  expect(source).toHaveBeenLastCalledWith({ action: "localWebRemove", id: "comfyui" });
  vi.resetModules();
  vi.stubGlobal("launcherPackages", { source, t3Supported: false, macToolsSupported: true });
  const intel = await import("./library");
  const intelComfy = intel.editors.find((entry) => entry.id === "comfyui")!;
  expect(intel.canLaunch(intelComfy)).toBe(false);
  expect(intel.canGet(intelComfy)).toBe(false);
});

it("offers Intel Mac tabs independently of the ARM-only guest and native bundles", async () => {
  setup();
  vi.stubGlobal("launcherPackages", {
    source: vi.fn(),
    t3Supported: false,
    macToolsSupported: true,
  });
  const { editors, canGet, canLaunch } = await import("./library");
  for (const id of [
    "hyperframes",
    "plannotator",
    "opencode",
    "code-server",
    "memos",
    "syncthing",
    "openclaw",
    "open-webui",
    "univer",
    "t3",
    "appflowy",
    "dbeaver",
    "zed",
    "ghostty",
    "comfyui",
  ]) {
    const app = editors.find((entry) => entry.id === id)!;
    const supported = [
      "hyperframes",
      "plannotator",
      "opencode",
      "code-server",
      "memos",
      "syncthing",
      "openclaw",
      "open-webui",
      "univer",
    ].includes(id);
    expect(canGet(app), id).toBe(supported);
    expect(canLaunch(app), id).toBe(supported);
  }
});

it("enables T3 and its Store mods on Intel Mac and Linux while keeping Apple-silicon-only apps gated", async () => {
  for (const host of [
    {
      name: "intel-mac",
      bridge: { t3Supported: true, appleSiliconSupported: false, macToolsSupported: true },
      macToolSupported: true,
    },
    {
      name: "linux",
      bridge: { t3Supported: true, appleSiliconSupported: false, macToolsSupported: false },
      macToolSupported: false,
    },
  ]) {
    vi.resetModules();
    setup();
    vi.stubGlobal("launcherPackages", { source: vi.fn(), ...host.bridge });
    const lib = await import("./library");
    const t3 = lib.editors.find((entry) => entry.id === "t3")!;
    expect(lib.canLaunch(t3), `${host.name}:t3:launch`).toBe(true);
    expect(lib.canGet(t3), `${host.name}:t3:get`).toBe(true);
    expect(lib.canMakeMod(t3), `${host.name}:t3:makeMod`).toBe(true);
    expect(lib.supportsStoreMods("t3"), `${host.name}:t3:storeMods`).toBe(true);
    for (const appleSiliconOnly of ["appflowy", "dbeaver", "zed", "ghostty", "comfyui"]) {
      const app = lib.editors.find((entry) => entry.id === appleSiliconOnly)!;
      expect(lib.canLaunch(app), `${host.name}:${appleSiliconOnly}:launch`).toBe(false);
      expect(lib.canGet(app), `${host.name}:${appleSiliconOnly}:get`).toBe(false);
    }
    const hyperframes = lib.editors.find((entry) => entry.id === "hyperframes")!;
    expect(lib.canLaunch(hyperframes), `${host.name}:hyperframes`).toBe(host.macToolSupported);
  }
});

it("does not leave Studio running if the user leaves during setup", async () => {
  setup();
  const pending = Promise.withResolvers<{ version: string }>();
  const source = vi.fn(() => pending.promise);
  vi.stubGlobal("launcherPackages", { source });
  const library = await import("./library");
  const studio = library.editors.find((app) => app.id === "hyperframes")!;
  expect(studio).toBeDefined();
  const opening = library.acquire(studio, "get");
  library.setEditor(null);
  pending.resolve({ version: "0.10.42" });
  await opening;
  expect(library.activeEditor()).toBeNull();
  expect(source).toHaveBeenLastCalledWith({ action: "close", id: studio.id, force: true });
});

it.each(["worldmonitor", "drawdb"])(
  "opens %s in its own desktop view and leaves ordinary website frames alone",
  async (id) => {
    setup();
    const source = vi.fn(async () => ({ version: "web" }));
    vi.stubGlobal("launcherPackages", { source, t3Supported: false });
    const library = await import("./library");
    const site = library.editors.find((app) => app.id === id)!;
    expect(site).toBeDefined();
    await library.acquire(site, "open");
    expect(library.activeEditor()).toBe(site.id);
    const markmap = library.editors.find((app) => app.id === "markmap")!;
    await library.acquire(markmap, "open");
    expect(library.activeEditor()).toBe(markmap.id);
    await library.acquire(site, "open");
    library.closeEditor(site.id);
    expect(source.mock.calls).toEqual([
      [{ action: "open", id: site.id }],
      [{ action: "close", id: site.id, force: true }],
    ]);
  },
);

it.each([true, false])(
  "passes the explicit Explore choice to T3 (exploring %s)",
  async (explore) => {
    const { ensure } = setup();
    const source = vi.fn(async () => ({ version: "0.1.16" }));
    vi.stubGlobal("launcherPackages", { source, ensure, t3Supported: true });
    const { setExploringWithoutAI } = await import("../../lib/appLauncher");
    const { acquire, t3App } = await import("./library");
    setExploringWithoutAI(explore);
    await acquire(t3App, "get");
    expect(source).toHaveBeenCalledWith(
      explore ? { action: "open", deferMacAgents: true } : { action: "open" },
    );
  },
);

it("keeps one pane visible: hiding the app pane shows the chat and locks chat close until it returns", async () => {
  setup();
  const library = await import("./library");
  library.setEditor("figcraft", true);
  library.toggleEditorChat();
  expect(library.activeEditorChat()).toBeNull();
  library.setAppPaneHidden(true);
  expect(library.activeEditorChat()).toBe("figcraft");
  library.toggleEditorChat();
  expect(library.activeEditorChat()).toBe("figcraft");
  library.setAppPaneHidden(false);
  library.toggleEditorChat();
  expect(library.activeEditorChat()).toBeNull();
  library.setAppPaneHidden(true);
  library.setEditor("gridcraft", true);
  library.toggleEditorChat();
  expect(library.activeEditorChat()).toBeNull();
});

it("binds an external theme edit and its undo to the exact visible launcher tab and edition", async () => {
  const { saved } = setup();
  vi.stubGlobal("window", { location: { protocol: "t3code:" } });
  let receive!: (
    input: import("@agent-native/shell/launcherControl").LauncherControl,
  ) => import("@agent-native/shell/launcherControl").LauncherResult;
  vi.stubGlobal("launcherPackages", {
    onControl: (listener: typeof receive) => {
      receive = listener;
    },
  });
  const library = await import("./library");
  let visible = true;
  library.subscribeLauncherControl(() => visible);
  const app = library.editors.find((entry) => entry.id === "figcraft")!;
  const base = {
    appId: app.id,
    version: app.web!.version,
    editionId: "edition-abc123",
    environmentId: "test",
    generation: 1,
    expires: Number.MAX_SAFE_INTEGER,
  };
  expect(receive({ ...base, action: "open", checkedAt: 1 })).toEqual({ status: "opened" });
  const inspect = () => {
    const current = receive({ ...base, action: "inspect" });
    if (current.status !== "ok") throw new Error("Missing active editor");
    return current;
  };
  expect(receive({ ...base, action: "open", checkedAt: 1, generation: 0 }).status).toBe(
    "stale_target",
  );
  const first = inspect();
  const edit = { ...base, action: "matchTheme" as const, enabled: false, target: first.target };
  visible = false;
  expect(receive(edit).status).toBe("stale_target");
  visible = true;
  expect(receive({ ...edit, expires: 0 }).status).toBe("stale_target");
  using store = vi.spyOn(localStorage, "setItem");
  const failSave = () =>
    store.mockImplementationOnce(() => {
      throw new Error("Storage full");
    });
  failSave();
  expect(receive(edit)).toEqual({ status: "save_failed" });
  expect(receive(edit).status).toBe("stale_target");
  expect(inspect()).toMatchObject({ matchTheme: true, canUndo: false });
  library.togglePin(app.id);
  expect(saved().installed.figcraft.mods).toEqual(["original-tabs"]);
  edit.target = inspect().target;
  store.mockImplementationOnce(() => {});
  expect(receive(edit)).toEqual({ status: "save_failed" });
  expect(inspect().matchTheme).toBe(true);
  edit.target = inspect().target;
  expect(receive(edit)).toMatchObject({ status: "ok", matchTheme: false, canUndo: true });
  expect(saved().installed.figcraft.mods).toEqual(["original-tabs", "independent-theme"]);
  expect(receive(edit).status).toBe("stale_target");
  const after = inspect();
  expect(after.matchTheme).toBe(false);
  const undo = { ...base, action: "undo" as const, target: after.target };
  failSave();
  expect(receive(undo)).toEqual({ status: "save_failed" });
  expect(receive(undo).status).toBe("stale_target");
  expect(inspect()).toMatchObject({ matchTheme: false, canUndo: true });
  expect(saved().installed.figcraft.mods).toEqual(["original-tabs", "independent-theme"]);
  undo.target = inspect().target;
  expect(receive(undo)).toMatchObject({ matchTheme: true, canUndo: false });
  expect(saved().installed.figcraft.mods).toEqual(["original-tabs"]);
  expect(receive(undo).status).toBe("stale_target");
  for (const change of [
    { generation: 2 },
    { environmentId: "other" },
    { editionId: "edition-new123" },
  ])
    expect(receive({ ...edit, target: inspect().target, ...change }).status).toBe("stale_target");
  const old = inspect().target;
  library.setEditor(null);
  library.setEditor("figcraft");
  expect(receive({ ...edit, target: old }).status).toBe("stale_target");
  expect(saved().installed.figcraft.mods).toEqual(["original-tabs"]);
});

it("blocks new Mailspring installs but keeps existing copies openable and removable", async () => {
  const { ensure, saved } = setup();
  const previous = { version: "1.26.2", checkedAt: 123, mods: [], schedule: "manual" };
  localStorage.setItem(
    key,
    JSON.stringify({ installed: { mailspring: previous }, pins: [], recent: [] }),
  );
  const source = vi.fn(async () => ({ mailspring: { version: previous.version } }));
  vi.stubGlobal("launcherPackages", { source, ensure, t3Supported: true });
  const library = await import("./library");
  const app = library.editors.find((editor) => editor.id === "mailspring")!;
  expect(library.isNativeApp(app)).toBe(true);
  expect(library.canGet(app)).toBe(false);
  await library.acquire(app, "get");
  expect(source).not.toHaveBeenCalled();
  await library.acquire(app, "open");
  expect(source).toHaveBeenCalledWith({ action: "mailspringStatus" });
  expect(saved().installed.mailspring.version).toBe("1.26.2");
  expect(ensure).not.toHaveBeenCalled();
  library.closeEditor("mailspring");
  await library.removeEditor(app);
  expect(source).toHaveBeenLastCalledWith({ action: "mailspringRemove" });
  expect(saved().installed.mailspring).toBeUndefined();
});

it("keeps T3 installed until the host removes its runtime after closing", async () => {
  const { saved } = setup();
  const calls: string[] = [];
  let blocked = true;
  const source = async ({ action }: { action: string }) => {
    calls.push(action);
    if (action === "t3Remove" && blocked) throw new Error("busy");
    return { version: "1" };
  };
  vi.stubGlobal("launcherPackages", { source, t3Supported: true });
  vi.stubGlobal("window", { dispatchEvent: vi.fn(), localStorage });
  const { acquire, removeEditor, t3App } = await import("./library");
  await acquire(t3App, "open");
  expect(await removeEditor(t3App)).toBe(false);
  expect(saved().installed.t3).toBeDefined();
  blocked = false;
  expect(await removeEditor(t3App)).toBe(true);
  expect(calls).toEqual(["open", "close", "t3Remove", "close", "t3Remove"]);
  expect(saved().installed.t3).toBeUndefined();
});

it("serializes T3 close and immediate reopen without recreating the workspace", async () => {
  const { ensure } = setup();
  const closing = Promise.withResolvers<object>();
  const calls: string[] = [];
  const source = vi.fn(async ({ action }: { action: string }) => {
    calls.push(action);
    return action === "close" ? closing.promise : { version: "1" };
  });
  vi.stubGlobal("launcherPackages", { source, ensure, t3Supported: true });
  vi.stubGlobal("window", { dispatchEvent: vi.fn() });
  const { acquire, t3App, closeEditor, activeEditor } = await import("./library");
  await acquire(t3App, "open");
  closeEditor(t3App.id);
  const next = acquire(t3App, "open");
  expect(calls).toEqual(["open", "close"]);
  expect(activeEditor()).toBeNull();
  closing.resolve({});
  await next;
  expect(calls).toEqual(["open", "close", "open"]);
  expect(activeEditor()).toBe(t3App.id);
  expect(ensure).not.toHaveBeenCalled();
});

it("shares a first Get with early and ready mod selections before the picker closes", async () => {
  const { ensure, saved } = setup();
  const opening = Promise.withResolvers<{ version: string }>();
  const source = vi.fn(() => opening.promise);
  vi.stubGlobal("launcherPackages", { source, ensure, t3Supported: true });
  vi.stubGlobal("window", { dispatchEvent: vi.fn() });
  const { acquire, acquireForMod, t3App, pendingAppSetup } = await import("./library");
  const hold = Promise.withResolvers<void>();
  const beforeOpen = vi.fn(() => hold.promise);
  const first = acquire(t3App, "get", undefined, false, beforeOpen);
  const pick = () => acquireForMod(t3App, new AbortController().signal, { authorized: true });
  expect(pendingAppSetup(t3App.id)).toBeDefined();
  const early = Promise.all([pick(), pick(), pick()]);
  const controller = new AbortController();
  const cancelled = acquireForMod(t3App, controller.signal, { authorized: true });
  controller.abort();
  await expect(cancelled).resolves.toBe(false);
  opening.resolve({ version: "1" });
  await expect(early).resolves.toEqual([true, true, true]);
  expect(beforeOpen).toHaveBeenCalledOnce();
  await expect(Promise.all([pick(), pick(), pick()])).resolves.toEqual([true, true, true]);
  hold.resolve();
  await first;
  expect(pendingAppSetup(t3App.id)).toBeUndefined();
  expect(saved().installed.t3.version).toBe("1");
  await expect(pick()).resolves.toBe(true);
  expect(source).toHaveBeenCalledOnce();
});

it("acquireForMod reuses an existing install without opening or installing", async () => {
  const { ensure, saved } = setup();
  localStorage.setItem(
    key,
    JSON.stringify({
      pins: [],
      recent: [],
      installed: { t3: { version: "0.1.0", checkedAt: 1, mods: ["keep"], schedule: "weekly" } },
    }),
  );
  const source = vi.fn(async () => ({ status: "ready", version: "9.9.9", checkedAt: 1000 }));
  vi.stubGlobal("launcherPackages", { source, ensure, t3Supported: true });
  const library = await import("./library");
  await expect(
    library.acquireForMod(library.t3App, new AbortController().signal, { authorized: true }),
  ).resolves.toBe(true);
  expect(source).not.toHaveBeenCalled();
  expect(ensure).not.toHaveBeenCalled();
  expect(library.activeEditor()).toBeNull();
  expect(saved().installed.t3).toEqual({
    version: "0.1.0",
    checkedAt: 1,
    mods: ["keep"],
    schedule: "weekly",
  });
});

it.each([
  { id: "t3", version: "0.1.16", request: { action: "open", background: true } },
  {
    id: "hyperframes",
    version: "0.10.42",
    request: { action: "open", id: "hyperframes", background: true },
  },
])(
  "acquireForMod background-opens a missing $id, remembers it and does not navigate",
  async ({ id, version, request }) => {
    const { ensure, saved } = setup();
    const source = vi.fn().mockResolvedValue({ version });
    vi.stubGlobal("launcherPackages", { source, ensure, t3Supported: true });
    const library = await import("./library");
    const app = id === "t3" ? library.t3App : library.editors.find((entry) => entry.id === id)!;
    await expect(
      library.acquireForMod(app, new AbortController().signal, { authorized: true }),
    ).resolves.toBe(true);
    const sent = source.mock.calls[0]![0] as Record<string, unknown>;
    expect(sent).toEqual({ ...request, requestId: sent.requestId });
    expect(sent.requestId).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
    );
    expect(ensure).not.toHaveBeenCalled();
    expect(library.activeEditor()).toBeNull();
    expect(saved().installed[id]).toMatchObject({ version, mods: [] });
    source.mockClear();
    await expect(
      library.acquireForMod(app, new AbortController().signal, { authorized: true }),
    ).resolves.toBe(true);
    expect(source).not.toHaveBeenCalled();
  },
);

it("does not remember PhotoCraft after Cancel during its parent download, even on a late success", async () => {
  const { ensure, saved } = setup();
  const pending = Promise.withResolvers<{ version: string }>();
  const source = vi.fn(({ action }: { action: string; requestId?: string }) =>
    action === "open" ? pending.promise : Promise.resolve({}),
  );
  vi.stubGlobal("launcherPackages", { source, ensure, t3Supported: true });
  const library = await import("./library");
  const app = library.editors.find(({ id }) => id === "photocraft")!;
  const controller = new AbortController();
  const acquiring = library.acquireForMod(app, controller.signal, { authorized: true });
  await vi.waitFor(() =>
    expect(source).toHaveBeenCalledWith(
      expect.objectContaining({ action: "open", id: app.id, background: true }),
    ),
  );
  controller.abort();
  expect(source).toHaveBeenCalledWith({
    action: "cancelOpen",
    requestId: source.mock.calls[0]![0].requestId,
  });
  pending.resolve({ version: "1" });
  await expect(acquiring).resolves.toBe(false);
  expect(saved().installed?.photocraft).toBeUndefined();
  expect(ensure).not.toHaveBeenCalled();
  await expect(
    library.acquireForMod(app, new AbortController().signal, { authorized: true }),
  ).resolves.toBe(true);
  expect(saved().installed.photocraft.version).toBe("1");
});

it("does not accept a missing parent receipt and retries after storage recovers", async () => {
  setup();
  const source = vi.fn(async () => ({ version: "26.11.3" }));
  vi.stubGlobal("launcherPackages", { source, t3Supported: true });
  const library = await import("./library");
  const app = library.editors.find((item) => item.id === "memos")!;
  const get = () => library.acquireForMod(app, new AbortController().signal, { authorized: true });
  vi.spyOn(localStorage, "setItem").mockImplementationOnce(() => {});
  expect(await get()).toBe(false);
  expect(library.isAppInstalled(app.id)).toBe(false);
  expect(await get()).toBe(true);
  expect(source).toHaveBeenCalledTimes(2);
});

it("acquireForMod returns false with no phantom install on cancelled, failed or versionless replies, with a fresh UUID per attempt", async () => {
  const { ensure, saved } = setup();
  const source = vi
    .fn()
    .mockResolvedValueOnce({ setupIssue: "cancelled" })
    .mockRejectedValueOnce(new Error("open failed"))
    .mockResolvedValueOnce({ status: "ready", checkedAt: 1000 })
    .mockResolvedValueOnce({ status: "ready", version: "0.1.16", checkedAt: 1000 });
  vi.stubGlobal("launcherPackages", { source, ensure, t3Supported: true });
  const library = await import("./library");
  for (let attempt = 0; attempt < 3; attempt++) {
    await expect(
      library.acquireForMod(library.t3App, new AbortController().signal, { authorized: true }),
    ).resolves.toBe(false);
    expect(saved().installed?.t3).toBeUndefined();
    expect(library.activeEditor()).toBeNull();
  }
  await expect(
    library.acquireForMod(library.t3App, new AbortController().signal, { authorized: true }),
  ).resolves.toBe(true);
  expect(saved().installed.t3.version).toBe("0.1.16");
  const requestIds = source.mock.calls.map((call) => call[0]?.requestId).filter(Boolean);
  expect(requestIds).toHaveLength(4);
  for (const requestId of requestIds) {
    expect(requestId).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i);
  }
  expect(new Set(requestIds).size).toBe(4);
});

it.each([
  { name: "cancelled reply", reply: { setupIssue: "cancelled" } },
  {
    name: "late success",
    reply: { status: "ready", version: "0.1.16", checkedAt: 1000 },
  },
])(
  "acquireForMod cancels a pending background open ($name) and does not continue",
  async ({ reply }) => {
    const { ensure, saved } = setup();
    const pending = Promise.withResolvers<{
      setupIssue?: string;
      status?: string;
      version?: string;
      checkedAt?: number;
    }>();
    const source = vi.fn(({ action }: { action: string; requestId?: string }) =>
      action === "open" ? pending.promise : Promise.resolve({}),
    );
    vi.stubGlobal("launcherPackages", { source, ensure, t3Supported: true });
    const library = await import("./library");
    const controller = new AbortController();
    const acquiring = library.acquireForMod(library.t3App, controller.signal, { authorized: true });
    await vi.waitFor(() =>
      expect(source).toHaveBeenCalledWith(
        expect.objectContaining({ action: "open", background: true }),
      ),
    );
    const requestId = source.mock.calls[0]![0].requestId;
    controller.abort();
    await vi.waitFor(() =>
      expect(source).toHaveBeenCalledWith({ action: "cancelOpen", requestId }),
    );
    pending.resolve(reply);
    await expect(acquiring).resolves.toBe(false);
    expect(library.activeEditor()).toBeNull();
    expect(saved().installed?.t3).toBeUndefined();
  },
);

it("keeps a failed native install out of Recent and exposes readiness before the picker closes on retry", async () => {
  const { saved } = setup();
  const source = vi
    .fn()
    .mockRejectedValueOnce(new Error("Download interrupted"))
    .mockResolvedValueOnce({ dbeaver: { installed: true, version: "26.3.0" } });
  vi.stubGlobal("launcherPackages", { source, t3Supported: true });
  const { acquire, editors, pendingAppSetup, activeEditor } = await import("./library");
  const app = editors.find((a) => a.id === "dbeaver")!;
  const gate = Promise.withResolvers<void>();
  const beforeOpen = vi.fn(() => gate.promise);
  const first = acquire(app, "get", undefined, false, beforeOpen);
  await expect(pendingAppSetup(app.id)).resolves.toBe(false);
  await first;
  expect(beforeOpen).not.toHaveBeenCalled();
  expect(saved().installed?.[app.id]).toBeUndefined();
  expect(saved().recent ?? []).not.toContain(app.id);
  expect(activeEditor()).toBeNull();
  const retry = acquire(app, "get", undefined, false, beforeOpen);
  await expect(pendingAppSetup(app.id)).resolves.toBe(true);
  expect(beforeOpen).toHaveBeenCalledOnce();
  expect(activeEditor()).toBeNull();
  gate.resolve();
  await retry;
  expect(activeEditor()).toBe(app.id);
  expect(saved().recent).toEqual([app.id]);
  expect(pendingAppSetup(app.id)).toBeUndefined();
  expect(source.mock.calls.map(([req]) => req.action)).toEqual([
    "dbeaverInstall",
    "dbeaverInstall",
  ]);
  source.mockResolvedValue({ dbeaver: { installed: true, version: "26.3.0" } });
  await acquire(app, "open");
  expect(source).toHaveBeenLastCalledWith({ action: "dbeaverLaunch" });
});
it("cancels only the AppFlowy request started for the queued mod", async () => {
  const { saved } = setup();
  const pending = Promise.withResolvers<{ setupIssue: string }>();
  const source = vi.fn(({ action }: { action: string; requestId?: string }) =>
    action === "open" ? pending.promise : Promise.resolve({}),
  );
  vi.stubGlobal("launcherPackages", { source, t3Supported: true });
  const library = await import("./library");
  const app = library.editors.find((item) => item.id === "appflowy")!;
  const controller = new AbortController();
  const acquiring = library.acquireForMod(app, controller.signal, { authorized: true });
  await vi.waitFor(() => expect(source).toHaveBeenCalledOnce());
  const requestId = source.mock.calls[0]![0].requestId;
  expect(requestId).toBeTruthy();
  controller.abort();
  expect(source).toHaveBeenCalledWith({ action: "cancelOpen", requestId });
  pending.resolve({ setupIssue: "cancelled" });
  await expect(acquiring).resolves.toBe(false);
  expect(saved().installed?.appflowy).toBeUndefined();
});

it("prepares AppFlowy for a mod without launching it or creating a Recent entry", async () => {
  const { saved } = setup();
  const edition = { installed: true, source: "edition", version: "0.16.1" };
  const source = vi.fn(async ({ action }: { action: string }) =>
    action === "open" ? { version: edition.version } : { appflowy: edition },
  );
  vi.stubGlobal("launcherPackages", { source, t3Supported: true });
  const library = await import("./library");
  const app = library.editors.find((item) => item.id === "appflowy")!;
  await expect(
    library.acquireForMod(app, new AbortController().signal, { authorized: true }),
  ).resolves.toBe(true);
  expect(source.mock.calls.map(([request]) => request.action)).toEqual(["open", "appflowyStatus"]);
  expect(saved().installed.appflowy.version).toBe(edition.version);
  expect(saved().recent ?? []).not.toContain(app.id);
  expect(library.activeEditor()).toBeNull();
});

it("publishes only a real AppFlowy edition, retries and opens it again after restart", async () => {
  const { saved } = setup();
  const edition = { installed: true, source: "edition", version: "0.16.1" };
  const source = vi
    .fn()
    .mockResolvedValueOnce({ setupIssue: "cancelled" })
    .mockRejectedValueOnce(new Error("offline"))
    .mockResolvedValueOnce({ version: edition.version })
    .mockResolvedValueOnce({ appflowy: { ...edition, source: "system" } })
    .mockResolvedValueOnce({ version: edition.version })
    .mockResolvedValueOnce({ appflowy: edition })
    .mockRejectedValueOnce(new Error("launch failed"))
    .mockImplementation(async ({ action }: { action: string }) =>
      action === "open" ? { version: edition.version } : { appflowy: edition },
    );
  vi.stubGlobal("launcherPackages", { source, t3Supported: true });
  const library = await import("./library");
  const app = library.editors.find((item) => item.id === "appflowy")!;
  for (let i = 0; i < 4; i++) {
    await library.acquire(app, "get");
    expect(saved().installed?.appflowy).toBeUndefined();
    expect(saved().recent ?? []).not.toContain(app.id);
    expect(library.activeEditor()).not.toBe(app.id);
  }
  await library.acquire(app, "get");
  expect(saved().installed.appflowy.version).toBe(edition.version);
  expect(saved().recent).toEqual([app.id]);
  expect(library.activeEditor()).toBe(app.id);
  await library.acquire(app, "open");
  expect(source.mock.calls.at(-1)?.[0]).toEqual({ action: "appflowyLaunch" });
  library.closeEditor(app.id);
  expect(library.activeEditor()).not.toBe(app.id);
  vi.resetModules();
  const after = await import("./library");
  await after.acquire(app, "open");
  expect(source.mock.calls.slice(-3).map(([request]) => request.action)).toEqual([
    "open",
    "appflowyStatus",
    "appflowyLaunch",
  ]);
  expect(saved().recent).toEqual([app.id]);
});

it.each([
  ["zen", "1.26b"],
  ["brave", "1.101.66"],
  ["zed", "1.33.0"],
  ["ghostty", "1.4.0"],
  ["lapce", "0.4.6"],
  ["codeedit", "0.3.6"],
  ["drawio", "32.8.8"],
  ["compositor", COMPOSITOR_NATIVE_MANIFEST.version],
  ["bruno", "4.4.0"],
  ["rustyfiles", "1.3.0"],
  ["musescore", "4.7.8"],
  ["hex", "3.9.1"],
  ["handy", "0.10.3"],
  ["helio", "3.18"],
  ["audacity", "4.0.2"],
] as const)(
  "enables Store Get, native open and remove for %s on Apple silicon and hides it on Intel",
  async (id, version) => {
    const { saved } = setup();
    const source = vi.fn(async (req: { action: string; id?: string }) => {
      if (req.action === "nativeExternalRemove") {
        return { nativeExternal: { id, installed: false, version: null, pinnedVersion: version } };
      }
      return {
        nativeExternal: {
          id,
          supported: true,
          installed: true,
          version,
          pinnedVersion: version,
        },
      };
    });
    vi.stubGlobal("launcherPackages", { source, t3Supported: true });
    const library = await import("./library");
    const app = library.editors.find((item) => item.id === id)!;
    expect(app).toBeDefined();
    expect(library.isNativeApp(app)).toBe(true);
    expect(library.canGet(app)).toBe(true);
    expect(library.canLaunch(app)).toBe(true);

    expect(await library.acquireById(id, "get")).toEqual({ status: "opened", detail: app.name });
    expect(source.mock.calls).toEqual([
      [{ action: "nativeExternalInstall", id }],
      [{ action: "nativeExternalLaunch", id }],
    ]);
    expect(saved().installed[id].version).toBe(version);
    expect(saved().recent).toEqual([id]);
    expect(library.activeEditor()).toBe(id);
    expect(library.visibleChatEditor()).toBe(id);
    source.mockClear();

    // Open still targets the native process when its Mods pane is already visible.
    expect(await library.acquireById(id, "open")).toEqual({ status: "opened", detail: app.name });
    expect(source.mock.calls).toEqual([[{ action: "nativeExternalLaunch", id }]]);
    expect(saved().installed[id].version).toBe(version);
    expect(saved().recent).toEqual([id]);
    expect(library.activeEditor()).toBe(id);
    expect(library.visibleChatEditor()).toBe(id);

    // Only a person pressing Open asks for the app's window in front.
    source.mockClear();
    await library.acquireById(id, "open", undefined, true);
    await library.acquire(app, "storeOpen");
    const open = { action: "nativeExternalLaunch", id, front: true };
    expect(source.mock.calls).toEqual([[open], [open]]);

    await library.removeEditor(app);
    expect(source.mock.calls.at(-1)?.[0]).toEqual({ action: "nativeExternalRemove", id });
    expect(saved().installed[id]).toBeUndefined();

    // Failed external launch reports failed with error detail (not declined).
    source.mockRejectedValueOnce(new Error("Zed exited immediately (code 2)."));
    expect(await library.acquireById(id, "open")).toEqual({
      status: "failed",
      detail: "Zed exited immediately (code 2).",
    });

    // Superseded external open reports superseded when another selection interrupts it.
    let releaseLaunch!: () => void;
    source.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          releaseLaunch = () =>
            resolve({
              nativeExternal: {
                id,
                supported: true,
                installed: true,
                version,
                pinnedVersion: version,
              },
            });
        }),
    );
    const pendingOpen = library.acquireById(id, "open");
    library.setEditor(null);
    releaseLaunch();
    expect(await pendingOpen).toEqual({ status: "superseded", detail: app.name });

    vi.resetModules();
    vi.stubGlobal("launcherPackages", { source, t3Supported: false, macToolsSupported: true });
    const intel = await import("./library");
    const intelApp = intel.editors.find((item) => item.id === id)!;
    expect(intel.canGet(intelApp)).toBe(false);
    expect(intel.canLaunch(intelApp)).toBe(false);
    expect(await intel.acquireById(id, "get")).toEqual({ status: "unavailable" });
  },
);

it.each(["mixxx", "blood-browser"])("keeps %s manageable but unavailable for Get", async (id) => {
  setup();
  vi.stubGlobal("launcherPackages", { source: vi.fn(), t3Supported: true });
  const library = await import("./library");
  const app = library.editors.find((item) => item.id === id)!;
  expect(app).toBeDefined();
  expect(library.isUnlistedApp(id)).toBe(true);
  expect(library.canGet(app)).toBe(false);
  expect(await library.acquireById(id, "get")).toEqual({ status: "unavailable" });
});

it("counts a reloaded change as loaded only after its frame paints, never in a closed tab", async () => {
  setup();
  const library = await import("./library");
  const app = library.editors.find((entry) => entry.id === "figcraft")!;
  const url = "t3code://figcraft.artcraft.invalid/";
  await library.acquire(app, "open");
  const untrack = library.trackFramePaint(app.id);
  try {
    // Slow paint: the reload cleared pending, but the new frame has not reached the screen.
    library.noteModChanges([{ appId: app.id, id: "slow" }]);
    let loaded: boolean | undefined;
    void library.waitForModLoaded("slow", 15_000).then((value) => (loaded = value));
    library.setTabEdition(app.id, url);
    await Promise.resolve();
    expect(loaded).toBeUndefined();
    library.noteFramePainted(app.id, "https://other.example/");
    await Promise.resolve();
    expect(loaded).toBeUndefined();
    library.noteFramePainted(app.id, url);
    await vi.waitFor(() => expect(loaded).toBe(true));

    // A staged swap already showed the new frame.
    library.noteModChanges([{ appId: app.id, id: "staged" }]);
    const staged = library.waitForModLoaded("staged", 15_000);
    library.setTabEdition(app.id, url, undefined, true);
    await expect(staged).resolves.toBe(true);

    // Closing the tab drops the change: nothing shows it.
    library.noteModChanges([{ appId: app.id, id: "closed" }]);
    const closed = library.waitForModLoaded("closed", 15_000);
    library.setTabEdition(app.id, url);
    library.closeEditor(app.id);
    await expect(closed).resolves.toBe(false);
    await expect(library.waitForModLoaded("closed", 15_000)).resolves.toBe(false);
  } finally {
    untrack();
  }
});

it("keeps a change noted after a reload pending instead of cancelling it against the one that reload held", async () => {
  setup();
  const library = await import("./library");
  const app = library.editors.find((entry) => entry.id === "excalidraw")!;
  await library.acquire(app, "open");
  // Remove: the frame reloads onto the saved edition, which already holds that change.
  library.noteModChanges([{ appId: app.id, id: "code" }]);
  library.settleTabMods(app.id, new Set(["code"]));
  // Get: the same mod returns. It differs from the frame again, and is not an undo of the Remove.
  library.noteModChanges([{ appId: app.id, id: "code" }]);
  let loaded: boolean | undefined;
  void library.waitForModLoaded("code", 15_000).then((value) => (loaded = value));
  await Promise.resolve();
  expect(loaded).toBeUndefined();
  library.setTabEdition(app.id, "t3code://excalidraw.artcraft.invalid/", undefined, true);
  await vi.waitFor(() => expect(loaded).toBe(true));
});

async function openExcalidraw() {
  setup();
  const library = await import("./library");
  const app = library.editors.find((entry) => entry.id === "excalidraw")!;
  await library.acquire(app, "open");
  const pending = () => [...(library.liveTab(app.id)?.pendingMods ?? [])];
  return { library, app, pending };
}

it("honors a declined reopen until this app gets another change", async () => {
  const { library, app, pending } = await openExcalidraw();
  library.noteModChanges([{ appId: app.id, id: "cancelled-trial", update: true }]);
  library.noteModChanges([{ appId: "posthog", id: "other" }]);
  expect(pending()).toEqual(["cancelled-trial"]);
  library.noteModChanges([{ appId: app.id, id: "code" }]);
  expect(pending()).toEqual(["code"]);
  expect(library.liveTab(app.id)?.updatedMods?.has("cancelled-trial")).toBe(false);
  // Removing the new mod before a reload still leaves the old trial on screen.
  library.noteModChanges([{ appId: app.id, id: "code" }]);
  expect(pending()).toEqual(["code"]);
});

it("keeps an updated change pending when the same mod is removed before any reload", async () => {
  const { library, app, pending } = await openExcalidraw();
  // Update, declined by an unsaved guest: the frame still runs the old code.
  library.noteModChanges([{ appId: app.id, id: "code", update: true }]);
  expect(pending()).toEqual(["code"]);
  // Remove: the saved edition now has none, which the frame running the old code still differs from.
  library.noteModChanges([{ appId: app.id, id: "code" }]);
  expect(pending()).toEqual(["code"]);
  library.noteModChanges([{ appId: app.id, id: "code" }]);
  expect(pending()).toEqual(["code"]);
});

it("keeps a change pending when an update follows a Get the frame has not loaded", async () => {
  const { library, app, pending } = await openExcalidraw();
  library.noteModChanges([{ appId: app.id, id: "code" }]);
  library.noteModChanges([{ appId: app.id, id: "code", update: true }]);
  expect(pending()).toEqual(["code"]);
});

it("still cancels a Get against its Remove, and a reload ends an update's hold", async () => {
  const { library, app, pending } = await openExcalidraw();
  library.noteModChanges([{ appId: app.id, id: "code" }]);
  library.noteModChanges([{ appId: app.id, id: "code" }]);
  expect(pending()).toEqual([]);
  library.noteModChanges([{ appId: app.id, id: "code", update: true }]);
  library.settleTabMods(app.id, new Set(["code"]));
  expect(pending()).toEqual([]);
  // The reload took the update. A later Get and Remove cancel again.
  library.noteModChanges([{ appId: app.id, id: "code" }]);
  library.noteModChanges([{ appId: app.id, id: "code" }]);
  expect(pending()).toEqual([]);
});

it("installs JS Paint from managed static source on desktop, falls back to website without source, and honors a pinned package", async () => {
  const { saved, ensure } = setup();
  const source = vi.fn(async () => ({}));
  vi.stubGlobal("launcherPackages", { ensure, remove: vi.fn(), source, macToolsSupported: false });
  const library = await import("./library");
  const jspaint = library.editors.find((app) => app.id === "jspaint")!;
  expect(jspaint.web).toBeUndefined();
  expect(jspaint.url).toBe("");
  expect(library.canOpenSourceEdition(jspaint)).toBe(true);
  expect(library.canImportEditor(jspaint)).toBe(false);
  expect(library.opensWebsite(jspaint)).toBe(false);
  expect(library.canGet(jspaint)).toBe(true);
  // Other GitHub listings keep the import.
  expect(library.canImportEditor(library.editors.find((app) => app.id === "mermaid")!)).toBe(true);

  const pinned = {
    ...jspaint,
    web: { version: "1.1.0", url: "https://example.invalid/jspaint.zip", sha256: "0".repeat(64) },
  };
  expect(library.opensWebsite(pinned)).toBe(false);
  expect(library.canImportEditor(pinned)).toBe(false);
  expect(library.canGet(pinned)).toBe(true);
  await library.acquire(pinned, "get");
  expect(ensure).toHaveBeenCalledWith("jspaint", "weekly");
  expect(source).not.toHaveBeenCalled();

  await library.removeEditor(pinned);
  // Without desktop source runtime, JS Paint opens its website with no AI import.
  vi.resetModules();
  vi.stubGlobal("launcherPackages", { ensure, remove: vi.fn() });
  const webLibrary = await import("./library");
  const webJspaint = webLibrary.editors.find((app) => app.id === "jspaint")!;
  expect(webLibrary.canOpenSourceEdition(webJspaint)).toBe(false);
  expect(webLibrary.opensWebsite(webJspaint)).toBe(true);
  expect(webLibrary.canGet(webJspaint)).toBe(true);
  expect(webLibrary.canImportEditor(webJspaint)).toBe(false);
  await webLibrary.acquire(webJspaint, "storeOpen");
  expect(webLibrary.activeEditor()).toBe("jspaint");
  expect(saved().installed.jspaint).toBeUndefined();
  await webLibrary.acquire(webJspaint, "get");
  expect(saved().installed.jspaint.version).toBe("hosted");
  webLibrary.closeEditor("jspaint");
});

it("runs distinct Gets concurrently, keeps the newest selection and retries only the failed app", async () => {
  const { ensure, saved, remove } = setup();
  const first = Promise.withResolvers<Awaited<ReturnType<typeof ensure>>>();
  const second = Promise.withResolvers<Awaited<ReturnType<typeof ensure>>>();
  ensure.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
  const library = await import("./library");
  const get = (id: string) => library.acquireById(id, "get");
  const a = get("figcraft");
  const b = get("photocraft");
  expect(await get("figcraft")).toMatchObject({ status: "busy" });
  const figcraft = library.editors.find((app) => app.id === "figcraft")!;
  expect(await library.removeEditor(figcraft)).toBe(false);
  expect(remove).not.toHaveBeenCalled();
  expect(ensure.mock.calls.map(([id]) => id)).toEqual(["figcraft", "photocraft"]);
  second.reject(new Error("offline"));
  expect(await b).toMatchObject({ status: "failed" });
  expect(await get("photocraft")).toMatchObject({ status: "opened" });
  first.resolve({ url: "t3code://figcraft.artcraft.invalid/", version: "1", checkedAt: 1 });
  expect(await a).toMatchObject({ status: "superseded" });
  expect(library.activeEditor()).toBe("photocraft");
  expect(Object.keys(saved().installed).sort()).toEqual(["figcraft", "photocraft"]);
  expect(saved().recent).toEqual(["photocraft"]);
});

it.each([
  { held: "t3", mod: "excalidraw", hold: "open" },
  { held: "excalidraw", mod: "t3", hold: "editorStatus" },
])(
  "acquireForMod prepares $mod during $held's open without taking focus",
  async ({ held, mod, hold }) => {
    const { ensure, saved } = setup();
    const gate = Promise.withResolvers<void>();
    const source = vi.fn(async (request: { action: string }) => {
      if (request.action === hold) await gate.promise;
      if (request.action === "editorStatus") return { editionUrl: "https://edition.invalid/" };
      return { version: "1" };
    });
    vi.stubGlobal("launcherPackages", { source, ensure, t3Supported: true });
    vi.stubGlobal("window", { dispatchEvent: vi.fn() });
    const library = await import("./library");
    const app = (id: string) =>
      id === "t3" ? library.t3App : library.editors.find((entry) => entry.id === id)!;
    const first = library.acquire(app(held), "open");
    const pick = library.acquireForMod(app(mod), new AbortController().signal, {
      authorized: true,
    });
    expect(source.mock.calls.some(([request]) => request.action !== hold)).toBe(true);
    gate.resolve();
    await first;
    expect(await pick).toBe(true);
    expect(library.activeEditor()).toBe(held);
    expect(saved().installed[mod]).toBeDefined();
    expect(library.activeEditor()).not.toBe(mod);
  },
);

it("acquireForMod stops waiting for its own open when cancelled", async () => {
  const { ensure } = setup();
  const gate = Promise.withResolvers<void>();
  const source = vi.fn(async () => {
    await gate.promise;
    return { version: "1" };
  });
  vi.stubGlobal("launcherPackages", { source, ensure, t3Supported: true });
  vi.stubGlobal("window", { dispatchEvent: vi.fn() });
  const library = await import("./library");
  const board = library.t3App;
  const first = library.acquire(library.t3App, "open");
  const controller = new AbortController();
  const pick = library.acquireForMod(board, controller.signal, { authorized: true });
  controller.abort();
  await expect(pick).resolves.toBe(false);
  expect(source).toHaveBeenCalledOnce();
  gate.resolve();
  await first;
  expect(source).toHaveBeenCalledOnce();
});

it.each([
  "posthog",
  "super-productivity",
  "openpencil",
  "opendesign",
  "openslide",
  "presenton",
] as const)(
  "acquireForMod skips redundant modal base build for source-only %s when no stock archive exists, and syncInstalledSourceApp records it after install",
  async (id) => {
    const { saved } = setup();
    const calls: string[] = [];
    const source = vi.fn(async ({ action }: { action: string }) => {
      calls.push(action);
      if (action === "editorStock") return {};
      if (action === "editorStatus") {
        return { editionUrl: `t3code://${id}.artcraft.invalid/`, activeVersion: "2026-12-15" };
      }
      return {};
    });
    vi.stubGlobal("launcherPackages", { source, t3Supported: true });
    vi.stubGlobal("window", { dispatchEvent: vi.fn() });
    const library = await import("./library");
    const app = library.editors.find((entry) => entry.id === id)!;

    await expect(
      library.acquireForMod(app, new AbortController().signal, { authorized: true }),
    ).resolves.toBe(true);
    expect(calls).toEqual(["editorStock"]);
    expect(saved()?.installed?.[id]).toBeUndefined();

    await library.syncInstalledSourceApp(id);
    expect(saved()?.installed?.[id]?.version).toBe("2026-12-15");
  },
);

it("acquireForMod returns false and preserves the prerequisite error when editorStock fails", async () => {
  const { saved } = setup();
  const source = vi.fn(async ({ action }: { action: string }) => {
    if (action === "editorStock") throw new Error("fetch failed");
    return {};
  });
  vi.stubGlobal("launcherPackages", { source, t3Supported: true });
  vi.stubGlobal("window", { dispatchEvent: vi.fn() });
  const library = await import("./library");
  const posthog = library.editors.find((entry) => entry.id === "posthog")!;

  await expect(
    library.acquireForMod(posthog, new AbortController().signal, { authorized: true }),
  ).resolves.toBe(false);
  expect(saved()?.installed?.posthog).toBeUndefined();
  expect(library.consumePrerequisiteError("posthog")).toMatch(/Could not download PostHog/i);
});

it("requires an installed Store app and explicit pin, and checks T3 separately", async () => {
  setup();
  const source = vi.fn(async (request: { action: string }) =>
    request.action === "macAppPin"
      ? { enabled: true }
      : { nativeExternal: { id: "ghostty", installed: true, version: "1.4.0" } },
  );
  vi.stubGlobal("launcherPackages", { source, t3Supported: true, t3ShortcutSupported: true });
  const { acquireById } = await import("./library");
  expect(await acquireById("ghostty", "pin_to_dock")).toMatchObject({ status: "unavailable" });
  expect(source).not.toHaveBeenCalled();
  expect(await acquireById("ghostty", "get")).toMatchObject({ status: "opened" });
  expect(source).not.toHaveBeenCalledWith(expect.objectContaining({ action: "macAppPin" }));
  expect(await acquireById("ghostty", "pin_to_dock")).toEqual({
    status: "pinned",
    detail: "Ghostty",
  });
  expect(source).toHaveBeenLastCalledWith({
    action: "macAppPin",
    id: "ghostty",
    macApp: expect.objectContaining({ name: "Ghostty", url: "agentnative-app://open/ghostty" }),
  });
  source.mockRejectedValueOnce(new Error("Install T3 (Custom) first."));
  expect(await acquireById("t3", "pin_to_dock")).toEqual({
    status: "failed",
    detail: "Install T3 (Custom) first.",
  });
  expect(await acquireById("t3", "pin_to_dock")).toEqual({
    status: "pinned",
    detail: "T3 Code",
  });
});

it("counts a frame paint only for the exact guest the tab shows now", async () => {
  setup();
  const library = await import("./library");
  const fig = library.editors.find((app) => app.id === "figcraft")!;
  await library.acquire(fig, "open");
  const url = library.liveTab("figcraft")!.url;
  expect(library.framePainted("figcraft", url)).toBe(false);
  // A late paint from a guest the tab never showed is ignored.
  library.noteGuestVerified("figcraft", "t3code://old.artcraft.invalid/");
  expect(library.framePainted("figcraft", url)).toBe(false);
  library.noteFramePainted("figcraft", url);
  expect(library.framePainted("figcraft", url)).toBe(false);
  library.noteGuestVerified("figcraft", url);
  expect(library.framePainted("figcraft", url)).toBe(true);
  // A reload replaces the frame, so the old paint stops vouching for it.
  library.forgetFramePaint("figcraft");
  expect(library.framePainted("figcraft", url)).toBe(false);
  // Closing and reopening at the same address is a new guest as well.
  library.noteGuestVerified("figcraft", url);
  library.closeEditor("figcraft");
  await library.acquire(fig, "open");
  expect(library.framePainted("figcraft", url)).toBe(false);
});

it.each([
  {
    label: "stalled native transfer",
    error: () =>
      new Error("Download stalled for five minutes. Check your connection and try again."),
    expected: "downloadFailed",
  },
  {
    label: "model host refused the request",
    error: () => new Error("Meetily model download failed (HTTP 503)."),
    expected: "downloadFailed",
  },
  {
    label: "shared package disk full (LauncherPackages.ts:762)",
    error: () => new Error("Free up disk space and try again."),
    expected: "spaceFailed",
  },
  {
    label: "editor permission error (LauncherPackages.ts:766)",
    error: () => new Error("Check write permissions for the app folder and try again."),
    expected: "declined",
  },
  {
    label: "EACCES blocks download text fallback",
    error: () => Object.assign(new Error("download target not writable"), { code: "EACCES" }),
    expected: "declined",
  },
  {
    label: "Downloads file path stays general",
    error: () => new Error("Could not read /Users/Jane Doe/Downloads/Q4-salaries.csv"),
    expected: "declined",
  },
  {
    label: "plain network/offline words stay general",
    error: () => new Error("network drive offline in local cache"),
    expected: "declined",
  },
  {
    label: "wrong-size and checksum mismatch stay general",
    error: () => new Error("Excalidraw download has the wrong size."),
    expected: "declined",
  },
  {
    label: "checksum mismatch stays general",
    error: () => new Error("Node.js download did not match its pinned checksum."),
    expected: "declined",
  },
  {
    label: "unknown error without code stays general",
    error: () => new Error("unexpected archive layout"),
    expected: "declined",
  },
  {
    label: "fetch failed with UND_ERR_CONNECT_TIMEOUT",
    error: () =>
      new TypeError("fetch failed", {
        cause: Object.assign(new Error("connect timeout"), { code: "UND_ERR_CONNECT_TIMEOUT" }),
      }),
    expected: "downloadFailed",
  },
  {
    label: "fetch failed with UND_ERR_SOCKET",
    error: () =>
      new TypeError("fetch failed", {
        cause: Object.assign(new Error("socket closed"), { code: "UND_ERR_SOCKET" }),
      }),
    expected: "downloadFailed",
  },
  {
    label: "CERT_HAS_EXPIRED code",
    error: () => Object.assign(new Error("certificate expired"), { code: "CERT_HAS_EXPIRED" }),
    expected: "downloadFailed",
  },
  {
    label: "ENOTFOUND code",
    error: () => Object.assign(new Error("lookup failed"), { code: "ENOTFOUND" }),
    expected: "downloadFailed",
  },
  {
    label: "known download step",
    error: () => Object.assign(new Error("step failed"), { step: "node" }),
    expected: "downloadFailed",
  },
  {
    label: "unknown code does not block anchored host download message",
    error: () =>
      Object.assign(new Error("Excalidraw download failed (503)."), { code: "CUSTOM_TRANSIENT" }),
    expected: "downloadFailed",
  },
  {
    label: "EditorStock.ts:215 host download message",
    error: () => new Error("Excalidraw download failed (503)."),
    expected: "downloadFailed",
  },
  {
    label: "EditorBuildTools.ts:224 / DBeaverSource.ts:113 host download message",
    error: () => new Error("Could not download build tool (503)."),
    expected: "downloadFailed",
  },
  {
    label: "AppFlowySource.ts:556 host download message",
    error: () => new Error("AppFlowy download failed (503)."),
    expected: "downloadFailed",
  },
  {
    label: "MailspringApp.ts:597 host download message",
    error: () => new Error("Node.js download failed (503)."),
    expected: "downloadFailed",
  },
  {
    label: "T3Host.ts:325 host download message",
    error: () => new Error("T3 download failed (503)."),
    expected: "downloadFailed",
  },
  {
    label: "proxy failure across launcher IPC",
    error: () =>
      new Error(
        "Error invoking remote method 'desktop:launcher-source': Error: Can't reach the download address. Check your proxy settings.",
      ),
    expected: "unreachable",
  },
  {
    label: "DBeaverApp.ts:591 host download message",
    error: () => new Error("DBeaver download returned HTTP 503"),
    expected: "downloadFailed",
  },
  {
    label: "NativeExternalApp.ts:2845 host download message",
    error: () => new Error("Ghostty download returned HTTP 503"),
    expected: "downloadFailed",
  },
  {
    label: "package-manager whole-word net::ERR_INTERNET_DISCONNECTED in text",
    error: () => new Error("npm error request failed: net::ERR_INTERNET_DISCONNECTED"),
    expected: "downloadFailed",
  },
  {
    label: "package-manager whole-word ENOTFOUND in text",
    error: () => new Error("getaddrinfo ENOTFOUND registry.npmjs.org"),
    expected: "downloadFailed",
  },
])("classifies install failure: $label", async ({ error, expected }) => {
  setup();
  const source = vi.fn(async ({ action }: { action: string }) => {
    if (action === "editorStock") throw error();
    return {};
  });
  vi.stubGlobal("launcherPackages", { source, t3Supported: true });
  vi.stubGlobal("window", { dispatchEvent: vi.fn() });
  const library = await import("./library");
  const posthog = library.editors.find((entry) => entry.id === "posthog")!;
  const outcome = await library.acquire(posthog, {
    current: () => true,
    install: {
      direct: true,
      signal: new AbortController().signal,
      current: () => true,
      cancel: () => {},
      finish: () => {},
      run: async (resume: (visible: () => boolean) => Promise<{ status: string }>) =>
        (await resume(() => true)).status === "opened",
    } as never,
  });
  expect(outcome).toBe(expected);
  if (expected === "unreachable") {
    const { trackDesktopEvent } = await import("~/lib/analytics");
    expect(trackDesktopEvent).toHaveBeenCalledWith(
      "desktop.app.install_failed",
      expect.objectContaining({ errorCategory: "download", downloadReason: "proxy" }),
    );
  }
});

it.each<{
  label: string;
  error: () => Error;
  userOutcome: "declined" | "downloadFailed" | "spaceFailed";
  repairable: boolean;
}>([
  {
    label: "generic 'The download failed' keeps repair turn without widening user banner",
    error: () => new Error("The download failed"),
    userOutcome: "declined",
    repairable: true,
  },
  {
    label: "'fetch failed at /Users/private' keeps repair turn without widening user banner",
    error: () => new Error("fetch failed at /Users/private"),
    userOutcome: "declined",
    repairable: true,
  },
  {
    label: "network text keeps repair turn without widening user banner",
    error: () => new Error("Network error while contacting mirror"),
    userOutcome: "declined",
    repairable: true,
  },
  {
    label: "offline text keeps repair turn without widening user banner",
    error: () => new Error("System appears offline"),
    userOutcome: "declined",
    repairable: true,
  },
  {
    label: "missing dependencies keeps repair turn",
    error: () => new Error("npm ERESOLVE missing dependencies in node_modules"),
    userOutcome: "declined",
    repairable: true,
  },
  {
    label: "missing Rust toolchain keeps repair turn",
    error: () => new Error("rustup target wasm32-unknown-unknown is not installed"),
    userOutcome: "declined",
    repairable: true,
  },
  {
    label: "strict host download error keeps both user banner and repair turn",
    error: () => new Error("Excalidraw download failed (503)."),
    userOutcome: "downloadFailed",
    repairable: true,
  },
  {
    label: "EACCES on a file named 'download' does NOT tell the user to check their connection",
    error: () =>
      Object.assign(new Error("EACCES: permission denied, open '/tmp/download/app.dmg'"), {
        code: "EACCES",
      }),
    userOutcome: "declined",
    repairable: true,
  },
  {
    label: "insufficient space never gets an automatic repair turn",
    error: () => new Error("ENOSPC: no space left on device"),
    userOutcome: "spaceFailed",
    repairable: false,
  },
  {
    label: "heap OOM never gets an automatic repair turn",
    error: () => new Error("FATAL ERROR: JavaScript heap out of memory"),
    userOutcome: "declined",
    repairable: false,
  },
  {
    label: "unrelated generic error gets neither user download banner nor repair turn",
    error: () => new Error("Process exited with code 1"),
    userOutcome: "declined",
    repairable: false,
  },
])(
  "keeps user download message separate from agent repairability: $label",
  async ({ error, userOutcome, repairable }) => {
    setup();
    const source = vi.fn(async ({ action }: { action: string }) => {
      if (action === "editorStock") throw error();
      return {};
    });
    vi.stubGlobal("launcherPackages", { source, t3Supported: true });
    vi.stubGlobal("window", { dispatchEvent: vi.fn() });
    const library = await import("./library");
    const posthog = library.editors.find((entry) => entry.id === "posthog")!;
    let seenRepairable = false;
    const outcome = await library.acquire(posthog, {
      current: () => true,
      install: {
        direct: true,
        signal: new AbortController().signal,
        current: () => true,
        cancel: () => {},
        finish: () => {},
        run: async (
          resume: (
            visible: () => boolean,
          ) => Promise<{ status: string; repairable?: boolean; detail?: string }>,
        ) => {
          const result = await resume(() => true);
          seenRepairable = result.repairable === true;
          return result.status === "opened";
        },
      } as never,
    });
    expect(outcome).toBe(userOutcome);
    expect(seenRepairable).toBe(repairable);
  },
);

it("treats any non-closed reply or error as not closed and aborts Remove on an open AppTab", async () => {
  setup();
  let closeMode: "reject" | "empty" | "false" | "true" = "reject";
  const source = vi.fn(async ({ action }: { action: string }) => {
    if (action === "open") return { version: "1" };
    if (action === "close") {
      if (closeMode === "reject") throw new Error("ipc failed");
      if (closeMode === "empty") return {};
      return { closed: closeMode === "true" };
    }
    if (action === "localWebRemove") return {};
    return {};
  });
  vi.stubGlobal("launcherPackages", { source, t3Supported: false, macToolsSupported: true });
  vi.stubGlobal("window", { dispatchEvent: vi.fn() });
  const library = await import("./library");
  const memos = library.editors.find((entry) => entry.id === "memos")!;
  await library.acquire(memos, "get");
  expect(library.liveTab(memos.id)).toBeDefined();

  for (const mode of ["reject", "empty", "false"] as const) {
    closeMode = mode;
    expect(await library.closeAppTab(memos.id)).toBe(false);
    expect(library.liveTab(memos.id)).toBeDefined();
    expect(await library.removeEditor(memos)).toBe(false);
    expect(source).not.toHaveBeenCalledWith({ action: "localWebRemove", id: memos.id });
    expect(library.liveTab(memos.id)).toBeDefined();
  }

  closeMode = "true";
  expect(await library.removeEditor(memos)).toBe(true);
  expect(source).toHaveBeenCalledWith({ action: "localWebRemove", id: memos.id });
  expect(library.liveTab(memos.id)).toBeUndefined();
});

it.each(["get", "open"] as const)(
  "MailCraft %s builds only on Get and opens a previous browser install from cache",
  async (action) => {
    const { saved, ensure, remove } = setup();
    if (action === "open")
      localStorage.setItem(
        key,
        JSON.stringify({
          installed: {
            mailcraft: { version: "0.17.1", checkedAt: 123, schedule: "manual", mods: [] },
          },
        }),
      );
    let ready = false;
    const source = vi.fn(async ({ action }: { action: string }) => {
      if (action === "editorInstall") ready = true;
      return { nativeReady: ready, activeVersion: "0.19.0" };
    });
    vi.stubGlobal("launcherPackages", {
      source,
      ensure,
      remove,
      macToolsSupported: true,
      t3Supported: false,
    });
    const library = await import("./library");
    const app = library.editors.find((entry) => entry.id === "mailcraft")!;
    expect(library.canGet(app)).toBe(true);
    expect(library.isNativeApp(app)).toBe(true);
    await library.acquire(app, action);
    if (action === "open") {
      expect(ready).toBe(false);
      expect(ensure).toHaveBeenCalledWith("mailcraft", "manual");
      expect(saved().installed.mailcraft.version).toBe("0.17.1");
      const browser = library.liveTab(app.id);
      expect(browser?.url).toBeTruthy();
      expect(browser?.url).not.toContain("mailboxCopy");
      library.setEditor(app.id, true);
      source
        .mockImplementationOnce(async () => ({ nativeReady: false, activeVersion: "0.17.1" }))
        .mockRejectedValueOnce(new Error("offline"));
      await library.acquire(app, "get");
      expect(library.liveTab(app.id)).toBe(browser);
      await library.acquire(app, "get");
      expect(ready).toBe(true);
      expect(library.activeEditorChat()).toBe(app.id);
      library.setAppPaneHidden(true);
      library.setAppPaneHidden(false);
      expect(library.activeEditorChat()).toBe(app.id);
      expect(library.liveTab(app.id)).toBe(browser);
      await library.acquire(app, "open");
      expect(library.liveTab(app.id)).toBe(browser);
      library.closeEditor(app.id);
      await library.acquire(app, "open");
      expect(library.liveTab(app.id)?.url).toBe("");
      await library.browserMailbox();
      expect(ensure).toHaveBeenLastCalledWith("mailcraft", "manual");
      expect(library.liveTab(app.id)?.url).toBe(browser?.url);
      expect(saved().installed.mailcraft.version).toBe("0.19.0");
      return;
    }
    expect(ready).toBe(true);
    expect(saved().installed.mailcraft.version).toBe("0.19.0");
    expect(library.activeEditor()).toBe("mailcraft");
    expect(ensure).not.toHaveBeenCalled();
    library.closeEditor(app.id);
    await library.acquire(app, "open");
    expect(source.mock.calls.filter(([r]) => r.action === "editorInstall")).toHaveLength(1);
  },
);
it("leaves the browser edition on hosts without Mac tools", async () => {
  const { ensure } = setup();
  vi.stubGlobal("launcherPackages", {
    source: vi.fn(),
    ensure,
    macToolsSupported: false,
    t3Supported: false,
  });
  const library = await import("./library");
  const app = library.editors.find((entry) => entry.id === "mailcraft")!;
  expect(library.isNativeApp(app)).toBe(false);
  expect(app.web?.version).toBe("0.19.0");
});

it.each(["confirm", "cancel", "abort", "left", "missing", "stale", "cancel-transfer"] as const)(
  "anchors Meetily consent to the connected catalog Get without opening its background thread (%s)",
  async (scenario) => {
    const { saved } = setup();
    const signal = new AbortController();
    let origin = scenario !== "stale";
    const confirm = vi.fn(() => {
      if (scenario === "missing") return undefined;
      if (scenario === "left") origin = false;
      if (scenario === "abort") signal.abort();
      return Promise.resolve(scenario !== "cancel");
    });
    const source = vi.fn(async (request: { action: string; requestId?: string }) => {
      if (scenario === "cancel-transfer" && request.action === "nativeExternalInstall") {
        signal.abort();
        return { setupIssue: "cancelled" };
      }
      return { nativeExternal: { id: "meetily", installed: true, version: "0.5.1" } };
    });
    vi.stubGlobal("launcherPackages", { source, t3Supported: true });
    vi.doMock("~/confirmDialog", () => ({ requestConfirmDialog: confirm }));
    try {
      const library = await import("./library");
      const app = library.editors.find((item) => item.id === "meetily")!;
      const result = await library.acquire(app, {
        current: () => origin,
        install: {
          signal: signal.signal,
          current: () => false,
          atCatalogOrigin: () => origin,
          cancel: () => signal.abort(),
          finish: vi.fn(),
          run: async (resume: import("./library").ContinueInstall, verified: () => boolean) => {
            await resume(() => false);
            return verified();
          },
        } as never,
      });
      expect(confirm).toHaveBeenCalledTimes(scenario === "stale" ? 0 : 1);
      if (scenario === "cancel-transfer") {
        const requestId = source.mock.calls[0]?.[0].requestId;
        expect(requestId).toEqual(expect.any(String));
        expect(source.mock.calls).toEqual([
          [{ action: "nativeExternalInstall", id: "meetily", consented: true, requestId }],
          [{ action: "cancelOpen", requestId }],
        ]);
        expect(result).toBe("declined");
        expect(saved().installed?.meetily).toBeUndefined();
        return;
      }
      if (scenario !== "confirm") {
        expect(source).not.toHaveBeenCalled();
        expect(result).toBe("declined");
        return;
      }
      expect(result).toBeUndefined();
      expect(source.mock.calls).toEqual([
        [
          {
            action: "nativeExternalInstall",
            id: "meetily",
            consented: true,
            requestId: expect.any(String),
          },
        ],
      ]);
      expect(saved().installed.meetily.version).toBe("0.5.1");
      expect(library.activeEditor()).not.toBe("meetily");
    } finally {
      vi.doUnmock("~/confirmDialog");
    }
  },
);

it.each([true, false])(
  "requires fresh consent before repairing Meetily on Open (%s)",
  async (approved) => {
    setup();
    const confirm = vi.fn(async () => approved);
    const source = vi
      .fn()
      .mockResolvedValueOnce({ meetilyRepairRequired: true })
      .mockResolvedValue({ nativeExternal: { id: "meetily", installed: true, version: "0.5.1" } });
    vi.stubGlobal("launcherPackages", { source, t3Supported: true });
    vi.doMock("~/confirmDialog", () => ({ requestConfirmDialog: confirm }));
    try {
      const library = await import("./library");
      const app = library.editors.find((item) => item.id === "meetily")!;
      await library.acquire(app, "open");
      expect(confirm).toHaveBeenCalledOnce();
      expect(confirm).toHaveBeenCalledWith(
        expect.stringMatching(/Repair Meetily.*3.41 GB.*backups/),
        { variant: "default" },
      );
      const open = { action: "nativeExternalLaunch", id: "meetily" };
      expect(source.mock.calls).toEqual(
        approved
          ? [
              [open],
              [
                {
                  action: "nativeExternalInstall",
                  id: "meetily",
                  consented: true,
                  repairOnly: true,
                  requestId: expect.any(String),
                },
              ],
              [open],
            ]
          : [[open]],
      );
    } finally {
      vi.doUnmock("~/confirmDialog");
    }
  },
);

it("keeps an approved Meetily repair cancellable without blocking another Open", async () => {
  setup();
  const transfer = Promise.withResolvers<{ nativeExternal: { id: string; installed: boolean } }>();
  const source = vi.fn(async ({ action, id }: { action: string; id?: string }) => {
    if (action === "nativeExternalInstall") return transfer.promise;
    if (id === "meetily") return { meetilyRepairRequired: true };
    return { nativeExternal: { id, installed: true, version: "3.9.1" } };
  });
  vi.stubGlobal("launcherPackages", { source, t3Supported: true });
  vi.doMock("~/confirmDialog", () => ({ requestConfirmDialog: async () => true }));
  try {
    const library = await import("./library");
    const meetily = library.editors.find((app) => app.id === "meetily")!;
    const hex = library.editors.find((app) => app.id === "hex")!;
    const repair = library.acquire(meetily, "open");
    await vi.waitFor(() =>
      expect(source).toHaveBeenCalledWith(expect.objectContaining({ repairOnly: true })),
    );
    expect(await library.acquire(meetily, "storeOpen")).toBe("busy");
    await library.acquire(hex, "open");
    expect(source).toHaveBeenCalledWith({ action: "nativeExternalLaunch", id: "hex" });
    transfer.resolve({ nativeExternal: { id: "meetily", installed: true } });
    expect(await repair).toBe("superseded");
    expect(source.mock.calls.filter(([req]) => req.id === "meetily")).toHaveLength(2);
  } finally {
    vi.doUnmock("~/confirmDialog");
  }
});
