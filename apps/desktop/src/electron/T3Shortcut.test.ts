// @effect-diagnostics nodeBuiltinImport:off -- Compile a real local applet only inside a disposable account directory.
import * as NodeChildProcess from "node:child_process";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeUtil from "node:util";
import { afterEach, expect, it, vi } from "vite-plus/test";

vi.mock("node:os", { spy: true });

const flag = "--launcher-open-t3";
const execFile = NodeUtil.promisify(NodeChildProcess.execFile);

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
      argv: { value: [execPath, ...args] },
    }),
  );
  vi.stubEnv("HOME", profile);
  vi.stubEnv("AGENT_NATIVE_PROFILE_ROOT", profile);
  vi.stubEnv("AGENT_NATIVE_LAUNCHER", "1");
  vi.stubEnv("AGENT_NATIVE_ISOLATED", "1");
  vi.stubEnv("AGENT_NATIVE_PROOF_MODE", "1");
  vi.resetModules();
  return import("./T3Shortcut.ts");
}

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const tempHome = () => NodeFSP.mkdtempDisposable(NodePath.join(NodeOS.tmpdir(), "t3-shortcut-"));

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
  const target = NodePath.join(apps, "T3 Code (Agent Native).app");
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

// oxlint-disable-next-line t3code/no-global-process-runtime -- The native applet compiler is only available on macOS.
it.runIf(process.platform === "darwin")(
  "creates a signed local applet once, targeting only this launcher with no URL handlers",
  async () => {
    await using home = await tempHome();
    const root = await NodeFSP.realpath(home.path);
    const { installT3Shortcut } = await preview(root);
    const [target, concurrent] = await Promise.all([installT3Shortcut(), installT3Shortcut()]);
    expect(concurrent).toBe(target);
    expect(target).toBe(NodePath.join(root, "Applications", "T3 Code (Agent Native).app"));
    const plist = NodePath.join(target, "Contents/Info.plist");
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
