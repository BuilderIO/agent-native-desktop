// oxlint-disable effecttsgo/node-builtin-import -- Compile a real local applet only inside a disposable account directory.
import * as NodeChildProcess from "node:child_process";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeUtil from "node:util";
import { afterEach, expect, it, vi } from "vite-plus/test";
import { LAUNCHER_SOURCE_CHANNEL } from "../ipc/channels.ts";

vi.mock("node:os", { spy: true });
vi.mock("./MacAppletCompiler.ts", { spy: true });

const flag = "--launcher-open-t3";
const execFile = NodeUtil.promisify(NodeChildProcess.execFile);

function mainWindow(onRefresh = vi.fn()) {
  const frame = { detached: false, send: onRefresh };
  const close = vi.fn();
  const owner = {
    mainFrame: frame,
    isDestroyed: () => false,
    isCrashed: () => false,
    once: (_name: string, onClose: () => void) => close.mockImplementation(onClose),
  } as unknown as Electron.WebContents;
  return { owner, frame, close };
}

async function installed(
  home: string,
  args: readonly string[] = [],
  location = "/Applications",
  arch = "arm64",
  platform = "darwin",
) {
  const execPath = NodePath.join(location, "Agent-Native.app/Contents/MacOS/Agent-Native");
  vi.spyOn(NodeOS, "userInfo").mockReturnValue({ ...NodeOS.userInfo(), homedir: home });
  vi.stubGlobal(
    "process",
    Object.create(process, {
      execPath: { value: execPath },
      platform: { value: platform },
      arch: { value: arch },
      argv: { value: [execPath, ...args] },
      isMainFrame: { value: true },
    }),
  );
  vi.stubEnv("AGENT_NATIVE_PROOF_MODE", "1");
  vi.stubEnv("AGENT_NATIVE_PROFILE_ROOT", undefined);
  vi.stubEnv("AGENT_NATIVE_ISOLATED", undefined);
  vi.stubEnv("AGENT_NATIVE_LAUNCHER", undefined);
  vi.stubEnv("VITE_AGENT_NATIVE_LAUNCHER", undefined);
  vi.resetModules();
  return import("./T3Shortcut.ts");
}

async function preview(home: string, args: string[] = []) {
  const launcher = NodePath.join(home, 'Steve\'s "Mods"', "Agent Native Launcher.app");
  const execPath = NodePath.join(launcher, "Contents/MacOS/Agent Native Launcher");
  const profile = NodePath.join(home, ".agent-native-desktop-proof/launcher-preview");
  vi.spyOn(NodeOS, "userInfo").mockReturnValue({ ...NodeOS.userInfo(), homedir: home });
  vi.stubGlobal(
    "process",
    Object.create(process, {
      execPath: { value: execPath },
      platform: { value: "darwin" },
      arch: { value: "arm64" },
      argv: { value: [execPath, ...args] },
    }),
  );
  vi.stubEnv("HOME", profile);
  vi.stubEnv("AGENT_NATIVE_PROFILE_ROOT", profile);
  vi.stubEnv("AGENT_NATIVE_LAUNCHER", "1");
  vi.stubEnv("AGENT_NATIVE_ISOLATED", "1");
  vi.stubEnv("AGENT_NATIVE_PROOF_MODE", "1");
  vi.resetModules();
  const shortcut = await import("./T3Shortcut.ts");
  const { owner } = mainWindow(vi.fn(() => shortcut.setT3ShortcutPreference(owner, true)));
  shortcut.registerT3ShortcutWindow(owner);
  shortcut.setT3ShortcutPreference(owner, true);
  return shortcut;
}

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.doUnmock("electron");
  vi.doUnmock("node:child_process");
  vi.doUnmock("./T3Native.ts");
  vi.doUnmock("@clerk/electron/preload");
});

const tempHome = () => NodeFSP.mkdtempDisposable(NodePath.join(NodeOS.tmpdir(), "t3-shortcut-"));

it("takes the launcher state only from the main preload and ignores a saved opt-out", async () => {
  await using home = await tempHome();
  const origin = "agent-native-proof://app";
  const app = await installed(home.path, [
    "--launcher-mode=default",
    "--launcher-t3-shortcut",
    `--launcher-url=${origin}/`,
  ]);
  const open = vi.fn();
  let recheck: (() => void) | undefined;
  const { owner } = mainWindow(vi.fn(() => recheck?.()));
  app.registerT3ShortcutWindow(owner);
  app.listenForT3Shortcut(open);
  let saved: string | null = null;
  const events = Object.assign(new EventTarget(), {
    localStorage: {
      getItem(key: string) {
        if (key !== "agent-native:launcher-preview") return null;
        if (saved === "blocked") throw new Error("Storage unavailable");
        return saved;
      },
    },
  });
  vi.stubGlobal("location", { origin });
  vi.stubGlobal("window", events);
  vi.stubGlobal(
    "document",
    Object.assign(new EventTarget(), {
      documentElement: { style: { setProperty: vi.fn() } },
      fullscreenElement: null,
    }),
  );
  type Bridge = {
    enabledByDefault: boolean;
    t3ShortcutSupported: boolean;
    status(id: string): Promise<unknown>;
    source(request: { action: string; enabled?: boolean }): Promise<unknown>;
  };
  const exposed = new Map<string, Bridge>();
  const preferences: boolean[] = [];
  vi.doMock("@clerk/electron/preload", () => ({ exposeClerkBridge: vi.fn() }));
  vi.doMock("electron", () => ({
    contextBridge: {
      exposeInMainWorld: (name: string, bridge: Bridge) => exposed.set(name, bridge),
    },
    webFrame: { getZoomFactor: () => 1 },
    ipcRenderer: {
      sendSync: () => undefined,
      on: (channel: string, callback: () => void) => {
        if (channel === LAUNCHER_SOURCE_CHANNEL) recheck = callback;
      },
      invoke: async (channel: string, data: { action?: string; enabled?: boolean }) => {
        if (channel === LAUNCHER_SOURCE_CHANNEL && data.action === "shortcutPreference") {
          preferences.push(data.enabled === true);
          app.setT3ShortcutPreference(owner, data.enabled === true);
        }
      },
    },
  }));
  await import("../preload.ts");
  const bridge = exposed.get("launcherPackages")!;
  expect(bridge.t3ShortcutSupported).toBe(true);
  events.dispatchEvent(new Event("DOMContentLoaded"));
  expect(bridge.enabledByDefault).toBe(true);
  expect(preferences).toEqual([true]);
  await expect(bridge.status("figcraft")).resolves.toBeUndefined();
  expect(open).not.toHaveBeenCalled();
  await expect(bridge.source({ action: "shortcutPreference", enabled: false })).rejects.toThrow(
    "not available",
  );
  // A saved opt-out from the removed Labs switch must not disable the launcher.
  for (const stored of ["0", "invalid", "blocked"]) {
    saved = stored;
    events.dispatchEvent(new Event("storage"));
    await expect(bridge.status("figcraft")).resolves.toBeUndefined();
    await expect(bridge.source({ action: "shortcut" })).resolves.toBeUndefined();
  }
  expect(preferences).toEqual([true]);
  expect(open).not.toHaveBeenCalled();
  expect(app.dispatchT3Shortcut([flag])).toBe(true);
  expect(open).toHaveBeenCalledTimes(1);
  saved = "0";
  app.dispatchT3Shortcut([flag]);
  expect(open).toHaveBeenCalledTimes(2);
  expect(preferences).toEqual([true, true, true]);
  expect(await NodeFSP.readdir(home.path)).toEqual([]);
});

it("routes cold and warm update requests only after fresh launcher approval", async () => {
  await using home = await tempHome();
  const update = "--launcher-update-t3";
  const app = await installed(home.path, [update]);
  const open = vi.fn();
  const check = vi.fn();
  app.listenForT3Shortcut(open, check);
  const { owner } = mainWindow();
  app.registerT3ShortcutWindow(owner);
  expect(check).not.toHaveBeenCalled();
  app.setT3ShortcutPreference(owner, true);
  expect(check).toHaveBeenCalledTimes(1);
  expect(app.dispatchT3Shortcut([update])).toBe(true);
  expect(check).toHaveBeenCalledTimes(1);
  app.setT3ShortcutPreference(owner, true);
  expect(check).toHaveBeenCalledTimes(2);
  app.setT3ShortcutPreference(owner, false);
  expect(app.dispatchT3Shortcut([update])).toBe(false);
  expect(open).not.toHaveBeenCalled();
});

it.each(["cold", "early"] as const)(
  "requires a fresh window opt-in on %s launch, including after classic mode",
  async (entry) => {
    await using home = await tempHome();
    const app = await installed(home.path, entry === "cold" ? [flag] : []);
    const open = vi.fn();
    if (entry === "early") expect(app.dispatchT3Shortcut([flag])).toBe(true);
    app.listenForT3Shortcut(open);
    const { owner, frame, close } = mainWindow();
    app.registerT3ShortcutWindow(owner);
    app.setT3ShortcutPreference(mainWindow().owner, true);
    expect(open).not.toHaveBeenCalled();
    await expect(app.installT3Shortcut()).rejects.toThrow();
    app.setT3ShortcutPreference(owner, true);
    app.setT3ShortcutPreference(owner, true);
    expect(open).toHaveBeenCalledTimes(1);
    expect(app.dispatchT3Shortcut([flag])).toBe(true);
    expect(frame.send).toHaveBeenCalledWith(LAUNCHER_SOURCE_CHANNEL);
    expect(open).toHaveBeenCalledTimes(1);
    app.setT3ShortcutPreference(owner, false);
    expect(app.dispatchT3Shortcut([flag])).toBe(false);
    await expect(app.installT3Shortcut()).rejects.toThrow();
    app.setT3ShortcutPreference(owner, true);
    expect(open).toHaveBeenCalledTimes(1);
    app.dispatchT3Shortcut([flag]);
    app.setT3ShortcutPreference(owner, true);
    expect(open).toHaveBeenCalledTimes(2);
    close();
    app.setT3ShortcutPreference(owner, true);
    await expect(app.installT3Shortcut()).rejects.toThrow();
    expect(await NodeFSP.readdir(home.path)).toEqual([]);
  },
);

it("retries a lost IPC request only on a new launch and waits for consent again", async () => {
  await using home = await tempHome();
  const app = await installed(home.path);
  const { owner, frame } = mainWindow();
  const open = vi.fn();
  app.registerT3ShortcutWindow(owner);
  app.listenForT3Shortcut(open);
  app.setT3ShortcutPreference(owner, true);
  frame.send.mockImplementationOnce(() => {
    throw new Error("Window is reloading");
  });
  expect(app.dispatchT3Shortcut([flag])).toBe(false);
  app.setT3ShortcutPreference(owner, true);
  expect(open).not.toHaveBeenCalled();
  expect(app.dispatchT3Shortcut([flag])).toBe(true);
  // The first refresh response gets lost. Another user click retries it.
  expect(app.dispatchT3Shortcut([flag])).toBe(true);
  expect(frame.send).toHaveBeenCalledTimes(3);
  expect(open).not.toHaveBeenCalled();
  app.setT3ShortcutPreference(owner, true);
  expect(open).toHaveBeenCalledTimes(1);
});

it("withdraws an in-flight window request across Labs or document changes", async () => {
  await using home = await tempHome();
  const app = await installed(home.path, [flag]);
  const { owner, frame } = mainWindow();
  const open = vi.fn<Parameters<typeof app.listenForT3Shortcut>[0]>();
  app.registerT3ShortcutWindow(owner);
  app.listenForT3Shortcut(open);
  app.setT3ShortcutPreference(owner, true);
  const check = open.mock.calls[0]![0];
  expect(check()).toBe(true);
  // The renderer may report the same opt-in again while the guest is opening.
  app.setT3ShortcutPreference(owner, true);
  expect(check()).toBe(true);
  app.setT3ShortcutPreference(owner, false);
  app.setT3ShortcutPreference(owner, true);
  expect(check()).toBe(false);
  app.dispatchT3Shortcut([flag]);
  app.setT3ShortcutPreference(owner, true);
  const next = open.mock.calls[1]![0];
  expect(next()).toBe(true);
  frame.detached = true;
  expect(next()).toBe(false);
});

it("drops pending requests when the first window is classic and ignores a detached frame", async () => {
  await using home = await tempHome();
  const app = await installed(home.path, [flag]);
  const { owner, frame } = mainWindow();
  const open = vi.fn();
  app.registerT3ShortcutWindow(owner);
  app.setT3ShortcutPreference(owner, false);
  app.listenForT3Shortcut(open);
  app.setT3ShortcutPreference(owner, true);
  expect(open).not.toHaveBeenCalled();
  frame.detached = true;
  await expect(app.installT3Shortcut()).rejects.toThrow();
  app.dispatchT3Shortcut([flag]);
  app.setT3ShortcutPreference(owner, true);
  expect(frame.send).not.toHaveBeenCalled();
  expect(open).not.toHaveBeenCalled();
});

it("supports installed Intel Mac releases for T3 shortcuts and standalone apps", async () => {
  await using home = await tempHome();
  const app = await installed(home.path, [], "/Applications", "x64", "darwin");
  expect(app.supportsT3Shortcut()).toBe(true);
});

it.each(["moved", "linux", "isolated", "unbranded", "alternate profile", "smoke", "preview flags"])(
  "refuses an ineligible release (%s)",
  async (reason) => {
    await using home = await tempHome();
    const app = await installed(
      home.path,
      reason === "smoke" ? [flag, "--agent-native-desktop-smoke"] : [flag],
      reason === "moved" ? NodePath.join(home.path, "Downloads") : "/Applications",
      reason === "linux" ? "x64" : "arm64",
      reason === "linux" ? "linux" : "darwin",
    );
    if (reason === "isolated") vi.stubEnv("AGENT_NATIVE_ISOLATED", "1");
    if (reason === "unbranded") vi.stubEnv("AGENT_NATIVE_PROOF_MODE", undefined);
    if (reason === "alternate profile") vi.stubEnv("AGENT_NATIVE_PROFILE_ROOT", home.path);
    if (reason === "preview flags") vi.stubEnv("VITE_AGENT_NATIVE_LAUNCHER", "1");
    const open = vi.fn();
    app.listenForT3Shortcut(open);
    expect(app.supportsT3Shortcut()).toBe(false);
    expect(app.dispatchT3Shortcut([flag])).toBe(false);
    expect(open).not.toHaveBeenCalled();
    await expect(app.installT3Shortcut()).rejects.toThrow();
    expect(await NodeFSP.readdir(home.path)).toEqual([]);
  },
);

// oxlint-disable-next-line t3code/no-global-process-runtime -- Native tools only compile and inspect a temporary macOS applet.
it.runIf(process.platform === "darwin")(
  "keeps the selected installation when two copies exist and follows a move when the first is gone",
  async () => {
    await using home = await tempHome();
    const root = await NodeFSP.realpath(home.path);
    const local = NodePath.join(root, "Applications");
    const original = NodePath.join(local, "Agent-Native.app");
    const first = await installed(root, [], local);
    const { owner } = mainWindow();
    first.registerT3ShortcutWindow(owner);
    first.setT3ShortcutPreference(owner, true);
    const cancelled = first.installT3Shortcut();
    first.setT3ShortcutPreference(owner, false);
    await expect(cancelled).rejects.toThrow("no longer available");
    expect(await NodeFSP.readdir(local)).toEqual([]);
    await NodeFSP.mkdir(original);
    first.setT3ShortcutPreference(owner, true);
    const target = await first.installT3Shortcut();
    expect(target).toBe(NodePath.join(local, "T3 (Agent Native).app"));
    const script = await execFile("/usr/bin/osadecompile", [target]);
    expect(script.stdout).toContain(JSON.stringify(NodePath.join(local, "Agent-Native.app")));
    expect(script.stdout).toContain('"/Applications/Agent-Native.app"');
    expect(script.stdout).toContain("/usr/bin/codesign --verify --strict");
    await NodeFSP.rm(target, { recursive: true });
    await execFile("/usr/bin/osacompile", ["-o", target, "-e", script.stdout.trim()]);
    expect(await first.installT3Shortcut()).toBe(target);
    await execFile("/usr/bin/codesign", ["--verify", "--strict", target]);
    await NodeFSP.access(NodePath.join(target, "Contents/Resources/Code.icns"));
    const second = await installed(root, [flag]);
    const moved = mainWindow();
    const open = vi.fn();
    second.registerT3ShortcutWindow(moved.owner);
    second.listenForT3Shortcut(open);
    second.setT3ShortcutPreference(moved.owner, false);
    expect(open).not.toHaveBeenCalled();
    second.setT3ShortcutPreference(moved.owner, true);
    await expect(second.installT3Shortcut()).rejects.toThrow("different item");
    await NodeFSP.rmdir(original);
    expect(await second.installT3Shortcut()).toBe(target);
    await NodeFSP.rm(target, { recursive: true });
    await execFile("/usr/bin/osacompile", ["-o", target, "-e", script.stdout.trim()]);
    expect(await second.installT3Shortcut()).toBe(target);
    await NodeFSP.access(NodePath.join(target, "Contents/Resources/Code.icns"));
    expect((await execFile("/usr/bin/osadecompile", [target])).stdout).toBe(script.stdout);
    expect(open).not.toHaveBeenCalled();
  },
);

// oxlint-disable-next-line t3code/no-global-process-runtime -- Only the disposable applet uses macOS tools.
it.runIf(process.platform === "darwin")(
  "repairs a missing legacy target only when the entire old applet still matches",
  async () => {
    await using home = await tempHome();
    const root = await NodeFSP.realpath(home.path);
    const apps = NodePath.join(root, "Applications");
    await NodeFSP.mkdir(apps);
    const old = NodePath.join(apps, "Agent-Native.app");
    const target = NodePath.join(apps, "T3 (Agent Native).app");
    const original = `do shell script "/usr/bin/open -n " & quoted form of ${JSON.stringify(old)} & " --args ${flag}"`;
    await execFile("/usr/bin/osacompile", ["-o", target, "-e", original]);
    const app = await installed(root);
    const { owner } = mainWindow();
    app.registerT3ShortcutWindow(owner);
    app.setT3ShortcutPreference(owner, true);
    const extra = NodePath.join(target, "Notes");
    await NodeFSP.writeFile(extra, "Personal notes");
    await expect(app.installT3Shortcut()).rejects.toThrow("different item");
    expect(await NodeFSP.readFile(extra, "utf8")).toBe("Personal notes");
    await NodeFSP.unlink(extra);
    await NodeFSP.symlink("missing", old);
    await expect(app.installT3Shortcut()).rejects.toThrow("different item");
    await NodeFSP.unlink(old);
    expect(await app.installT3Shortcut()).toBe(target);
    await execFile("/usr/bin/codesign", ["--verify", "--strict", target]);
    const script = (await execFile("/usr/bin/osadecompile", [target])).stdout;
    expect(script).toContain('set appPath to "/Applications/Agent-Native.app"');
    expect(script).toContain(JSON.stringify(old));
    expect(await app.installT3Shortcut()).toBe(target);
    expect(await NodeFSP.readdir(apps)).toEqual(["T3 (Agent Native).app"]);
  },
);

it("delivers a cold request only once and routes early and subsequent requests until disposal", async () => {
  await using home = await tempHome();
  const { listenForT3Shortcut, dispatchT3Shortcut } = await preview(home.path, [flag]);
  const open = vi.fn();
  const dispose = listenForT3Shortcut(open);
  expect(open).toHaveBeenCalledTimes(1);
  expect(dispatchT3Shortcut(["t3code://app", flag + "=false"])).toBe(false);
  expect(dispatchT3Shortcut(["launcher", flag])).toBe(true);
  dispose();
  expect(open).toHaveBeenCalledTimes(2);
  listenForT3Shortcut(open)();
  expect(open).toHaveBeenCalledTimes(2);
  expect(dispatchT3Shortcut([flag])).toBe(true);
  expect(open).toHaveBeenCalledTimes(2);
  listenForT3Shortcut(open)();
  expect(open).toHaveBeenCalledTimes(3);
});

it.each([
  "AGENT_NATIVE_LAUNCHER",
  "AGENT_NATIVE_ISOLATED",
  "AGENT_NATIVE_PROOF_MODE",
  "AGENT_NATIVE_PROFILE_ROOT",
])("refuses launch and install without %s", async (key) => {
  await using home = await tempHome();
  const shortcut = await preview(home.path, [flag]);
  vi.stubEnv(key, undefined);
  vi.stubEnv("VITE_AGENT_NATIVE_LAUNCHER", "1");
  const open = vi.fn();
  shortcut.listenForT3Shortcut(open)();
  expect(shortcut.dispatchT3Shortcut([flag])).toBe(false);
  expect(open).not.toHaveBeenCalled();
  await expect(shortcut.installT3Shortcut()).rejects.toThrow();
  expect(await NodeFSP.readdir(home.path)).toEqual([]);
});

it("leaves unrelated items and symbolic links untouched", async () => {
  await using home = await tempHome();
  const { installT3Shortcut } = await preview(home.path);
  const apps = NodePath.join(home.path, "Applications");
  const target = NodePath.join(apps, "T3 (Agent Native).app");
  const unrelated = NodePath.join(home.path, "unrelated");
  await NodeFSP.mkdir(unrelated);
  await NodeFSP.symlink(unrelated, apps);
  await expect(installT3Shortcut()).rejects.toThrow();
  expect(await NodeFSP.readdir(unrelated)).toEqual([]);
  await NodeFSP.unlink(apps);
  await NodeFSP.mkdir(apps);
  await NodeFSP.symlink(unrelated, target);
  await expect(installT3Shortcut()).rejects.toThrow();
  expect((await NodeFSP.lstat(target)).isSymbolicLink()).toBe(true);
  await NodeFSP.unlink(target);
  await NodeFSP.mkdir(target);
  await expect(installT3Shortcut()).rejects.toThrow();
  expect(await NodeFSP.readdir(target)).toEqual([]);
});

it("retries a failed compile and installs one staged Code applet for concurrent requests", async () => {
  await using home = await tempHome();
  const { installT3Shortcut } = await preview(home.path);
  const compiler = await import("./MacAppletCompiler.ts");
  const apps = NodePath.join(home.path, "Applications");
  const target = NodePath.join(apps, "T3 (Agent Native).app");
  const error = new Error("Signature verification failed");
  const compile = vi.mocked(compiler.compileMacApplet);
  compile.mockRejectedValueOnce(error).mockImplementationOnce(async (applet, script, icon) => {
    expect(applet).not.toBe(target);
    expect(icon).toEqual({ name: "Code", source: expect.any(Function) });
    expect(icon?.source()).toMatchObject({ filename: "Code.svg" });
    const contents = NodePath.join(applet, "Contents");
    await NodeFSP.mkdir(contents, { recursive: true });
    await NodeFSP.writeFile(NodePath.join(contents, "script"), script);
  });

  await expect(installT3Shortcut()).rejects.toBe(error);
  expect(await NodeFSP.readdir(apps)).toEqual([]);
  const targets = await Promise.all([installT3Shortcut(), installT3Shortcut()]);
  expect(targets).toEqual([target, target]);
  expect(compile).toHaveBeenCalledTimes(2);
  const installedScript = await NodeFSP.readFile(NodePath.join(target, "Contents/script"), "utf8");
  expect(installedScript).toBe(
    `do shell script "/usr/bin/open -n " & quoted form of ${JSON.stringify(NodePath.join(home.path, 'Steve\'s "Mods"', "Agent Native Launcher.app"))} & " --args ${flag}"`,
  );
  expect(await NodeFSP.readdir(apps)).toEqual([NodePath.basename(target)]);
});

// oxlint-disable-next-line t3code/no-global-process-runtime -- The native applet compiler is only available on macOS.
it.runIf(process.platform === "darwin")(
  "creates a signed local applet once, targeting only this launcher with no URL handlers",
  async () => {
    await using home = await tempHome();
    const root = await NodeFSP.realpath(home.path);
    const { installT3Shortcut } = await preview(root);
    const [target, concurrent] = await Promise.all([installT3Shortcut(), installT3Shortcut()]);
    expect(concurrent).toBe(target);
    expect(target).toBe(NodePath.join(root, "Applications", "T3 (Agent Native).app"));
    const plist = NodePath.join(target, "Contents/Info.plist");
    const icon = NodePath.join(target, "Contents/Resources/Code.icns");
    expect((await NodeFSP.readFile(icon)).subarray(0, 4).toString()).toBe("icns");
    for (const key of ["CFBundleIconFile", "CFBundleIconName"]) {
      expect(
        (await execFile("/usr/bin/plutil", ["-extract", key, "raw", plist])).stdout.trim(),
      ).toBe("Code");
    }
    const before = await NodeFSP.stat(plist);
    expect(await installT3Shortcut()).toBe(target);
    expect((await NodeFSP.stat(plist)).ino).toBe(before.ino);
    const { stdout } = await execFile("/usr/bin/osadecompile", [target]);
    expect(stdout).toContain(
      JSON.stringify(NodePath.join(root, 'Steve\'s "Mods"', "Agent Native Launcher.app")),
    );
    expect(stdout).toContain("/usr/bin/open -n ");
    expect(stdout).toContain("--args --launcher-open-t3");
    const info = await execFile("/usr/bin/plutil", ["-p", plist]);
    expect(info.stdout).not.toMatch(/CFBundle(URL|Document)Types/);
    await execFile("/usr/bin/codesign", ["--verify", "--strict", target]);
    await NodeFSP.appendFile(plist, " ");
    await expect(installT3Shortcut()).rejects.toThrow();
    expect((await NodeFSP.readFile(plist, "utf8")).endsWith(" ")).toBe(true);
  },
);

it("refuses to add or remove a Desktop item it does not own", async () => {
  await using home = await tempHome();
  const shortcut = await preview(home.path);
  await expect(shortcut.addT3DesktopShortcut()).rejects.toThrow("Desktop folder");
  expect(await NodeFSP.readdir(home.path)).toEqual([]);
  const desktop = NodePath.join(home.path, "Desktop");
  const link = NodePath.join(desktop, "T3 (Agent Native).app");
  const elsewhere = NodePath.join(home.path, "elsewhere");
  await NodeFSP.mkdir(desktop);
  await NodeFSP.mkdir(elsewhere);
  await NodeFSP.mkdir(link);
  await NodeFSP.writeFile(NodePath.join(link, "keep"), "mine");
  await expect(shortcut.addT3DesktopShortcut()).rejects.toThrow("already exists");
  await expect(shortcut.removeT3DesktopShortcut()).rejects.toThrow("left alone");
  expect(await shortcut.hasT3DesktopShortcut()).toBe(false);
  expect(await NodeFSP.readdir(link)).toEqual(["keep"]);
  await NodeFSP.rm(link, { recursive: true });
  await NodeFSP.symlink(elsewhere, link);
  await expect(shortcut.addT3DesktopShortcut()).rejects.toThrow("already exists");
  await expect(shortcut.removeT3DesktopShortcut()).rejects.toThrow("left alone");
  expect(await NodeFSP.readlink(link)).toBe(elsewhere);
  expect(await NodeFSP.readdir(elsewhere)).toEqual([]);
  expect(await NodeFSP.readdir(home.path)).toEqual(["Desktop", "elsewhere"]);
});

it("removes nothing when the Desktop shortcut is already absent or the launcher is off", async () => {
  await using home = await tempHome();
  const shortcut = await preview(home.path);
  await shortcut.removeT3DesktopShortcut();
  expect(await shortcut.hasT3DesktopShortcut()).toBe(false);
  vi.stubEnv("AGENT_NATIVE_LAUNCHER", undefined);
  vi.stubEnv("AGENT_NATIVE_ISOLATED", undefined);
  await expect(shortcut.addT3DesktopShortcut()).rejects.toThrow();
  await expect(shortcut.removeT3DesktopShortcut()).rejects.toThrow();
  expect(await shortcut.hasT3DesktopShortcut()).toBe(false);
  expect(await NodeFSP.readdir(home.path)).toEqual([]);
});

// oxlint-disable-next-line t3code/no-global-process-runtime -- The native applet compiler is only available on macOS.
it.runIf(process.platform === "darwin")(
  "links the Desktop item to the Applications shortcut and removes only that link",
  async () => {
    await using home = await tempHome();
    const root = await NodeFSP.realpath(home.path);
    const shortcut = await preview(root);
    await NodeFSP.mkdir(NodePath.join(root, "Desktop"));
    const applet = NodePath.join(root, "Applications", "T3 (Agent Native).app");
    const link = NodePath.join(root, "Desktop", "T3 (Agent Native).app");
    const [added, again] = await Promise.all([
      shortcut.addT3DesktopShortcut(),
      shortcut.addT3DesktopShortcut(),
    ]);
    expect([added, again]).toEqual([link, link]);
    expect(await NodeFSP.readlink(link)).toBe(applet);
    expect(await shortcut.hasT3DesktopShortcut()).toBe(true);
    await shortcut.removeT3DesktopShortcut();
    expect(await shortcut.hasT3DesktopShortcut()).toBe(false);
    expect(await NodeFSP.readdir(NodePath.join(root, "Desktop"))).toEqual([]);
    expect((await NodeFSP.lstat(applet)).isDirectory()).toBe(true);
  },
);

it("keeps installed and updated Mac copies and their data in the active profile", async () => {
  await using account = await tempHome();
  await using profile = await tempHome();
  const app = await installed(account.path, [], NodePath.join(profile.path, "package"));
  vi.stubEnv("AGENT_NATIVE_PROFILE_ROOT", profile.path);
  vi.stubEnv("T3CODE_HOME", NodePath.join(profile.path, "state"));
  const { owner } = mainWindow();
  app.registerT3ShortcutWindow(owner);
  expect(app.supportsT3Shortcut()).toBe(true);
  expect(app.launcherHome()).toBeUndefined();
  expect(() => app.standaloneAppPath()).toThrow();
  app.setT3ShortcutPreference(owner, true);
  const root = await NodeFSP.realpath(profile.path);
  const target = app.standaloneAppPath();
  expect(target).toBe(NodePath.join(root, "Applications", "T3 (Custom).app"));
  expect(app.standaloneDataRoot()).toBe(NodePath.join(root, "T3 (Custom)"));
  const platform = await import("@t3tools/shared/HostProcess");
  vi.spyOn(platform.Platform, "defaultValue").mockReturnValue("darwin");
  const exec = vi.fn(async (file: string, args: string[]) => ({
    stdout: file === "/usr/bin/plutil" ? await NodeFSP.readFile(args.at(-1)!, "utf8") : "",
  }));
  vi.doMock("node:child_process", () => ({
    execFile: Object.assign(() => {}, { [NodeUtil.promisify.custom]: exec }),
  }));
  vi.doMock("./T3Native.ts", () => ({
    nativeBuild: "2",
    async stageNativeT3({
      stage,
      isolatedId,
      clientDir,
    }: {
      stage: string;
      isolatedId: string;
      clientDir: string;
    }) {
      expect(isolatedId).toMatch(/^com\.agentnative\.t3standalone\.qa/);
      const bundle = NodePath.join(stage, "new.app");
      await NodeFSP.mkdir(NodePath.join(bundle, "Contents", "Frameworks"), { recursive: true });
      await NodeFSP.writeFile(
        NodePath.join(bundle, "Contents", "Info.plist"),
        JSON.stringify({
          CFBundleIdentifier: isolatedId,
          T3StandaloneBuild: "0.1.16",
          T3NativeDesktop: "2",
          T3Edition: NodePath.basename(NodePath.dirname(clientDir)),
          T3SidebarUpdate: false,
        }),
      );
      return bundle;
    },
  }));
  const {
    buildT3Standalone,
    readT3StandaloneConfig,
    writeT3StandaloneConfig,
    standaloneUpdatePending,
  } = await import("./T3Standalone.ts");
  const data = app.standaloneDataRoot()!;
  const saved = NodePath.join(data, "profile", "existing.json");
  await NodeFSP.mkdir(NodePath.dirname(saved), { recursive: true });
  const previous = JSON.stringify({
    threads: ["synthetic"],
    draft: "unsent",
    settings: { theme: "dark" },
  });
  await NodeFSP.writeFile(saved, previous);
  for (const edition of ["original", "custom"]) {
    const clientDir = NodePath.join(root, "editions", edition, "dist");
    await NodeFSP.mkdir(clientDir, { recursive: true });
    await NodeFSP.writeFile(NodePath.join(clientDir, "index.html"), edition);
    if (edition === "custom") expect(await standaloneUpdatePending(target, clientDir)).toBe(true);
    await buildT3Standalone({
      appPath: app.standaloneAppPath(),
      root: data,
      electronApp: NodePath.join(root, "Agent-Native.app"),
      runtimeDir: NodePath.join(root, "runtime"),
      editionsRoot: NodePath.join(root, "editions"),
      native: { clientDir },
    });
    await writeT3StandaloneConfig(data, { clientDir });
    expect(await readT3StandaloneConfig(data)).toEqual({ clientDir });
    expect(await NodeFSP.readFile(saved, "utf8")).toBe(previous);
    expect(await standaloneUpdatePending(target, clientDir)).toBe(false);
    expect(
      await NodeFSP.readFile(NodePath.join(target, "Contents", "Info.plist"), "utf8"),
    ).toContain(edition);
  }
  expect(exec.mock.calls.some(([file]) => file.endsWith("lsregister"))).toBe(false);
  expect(await NodeFSP.readdir(account.path)).toEqual([]);
});

it("keeps the installed account destination when there is no isolated profile", async () => {
  await using account = await tempHome();
  const app = await installed(account.path);
  const { owner } = mainWindow();
  app.registerT3ShortcutWindow(owner);
  app.setT3ShortcutPreference(owner, true);
  expect(app.standaloneAppPath()).toBe(
    NodePath.join(account.path, "Applications", "T3 (Custom).app"),
  );
  expect(app.standaloneDataRoot()).toBe(
    NodePath.join(account.path, "Library/Application Support/T3 (Custom)"),
  );
});

it("rejects an unrelated state directory and redirected profile destinations", async () => {
  await using account = await tempHome();
  await using profile = await tempHome();
  const app = await installed(account.path);
  vi.stubEnv("AGENT_NATIVE_PROFILE_ROOT", profile.path);
  vi.stubEnv("T3CODE_HOME", NodePath.join(account.path, "state"));
  expect(app.supportsT3Shortcut()).toBe(false);
  vi.stubEnv("T3CODE_HOME", NodePath.join(profile.path, "state"));
  await NodeFSP.symlink(account.path, NodePath.join(profile.path, "Applications"), "dir");
  expect(app.supportsT3Shortcut()).toBe(false);
  expect(app.standaloneDataRoot()).toBeUndefined();
  expect(await NodeFSP.readdir(account.path)).toEqual([]);
});
