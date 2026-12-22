// oxlint-disable effecttsgo/node-builtin-import -- Compile a real local applet only inside a disposable account directory.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeUtil from "node:util";
import { afterEach, expect, it, vi } from "vite-plus/test";

vi.mock("node:os", { spy: true });
vi.mock("./MacDock.ts", () => ({ pinDockTile: vi.fn() }));
vi.mock("./T3Shortcut.ts", { spy: true });
vi.mock("./T3Standalone.ts", { spy: true });
vi.mock("./MacAppletCompiler.ts", { spy: true });

const execFile = NodeUtil.promisify(NodeChildProcess.execFile);
const url = "https://labs.agent-native.com/mail-2";

async function account(home: string, location = "/Applications") {
  const execPath = NodePath.join(location, "Agent-Native.app/Contents/MacOS/Agent-Native");
  vi.spyOn(NodeOS, "userInfo").mockReturnValue({ ...NodeOS.userInfo(), homedir: home });
  vi.stubGlobal(
    "process",
    Object.create(process, {
      execPath: { value: execPath },
      platform: { value: "darwin" },
      arch: { value: "arm64" },
      argv: { value: [execPath] },
    }),
  );
  vi.stubEnv("AGENT_NATIVE_PROOF_MODE", "1");
  vi.stubEnv("AGENT_NATIVE_PROFILE_ROOT", undefined);
  vi.stubEnv("AGENT_NATIVE_ISOLATED", undefined);
  vi.stubEnv("AGENT_NATIVE_LAUNCHER", undefined);
  vi.stubEnv("VITE_AGENT_NATIVE_LAUNCHER", undefined);
  vi.resetModules();
  return import("./MacAppShortcuts.ts");
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  vi.clearAllMocks();
});

it("names the applet from the display name and never collides with a real app", async () => {
  const { macAppBundleName } = await import("./MacAppShortcuts.ts");
  expect(macAppBundleName("Team Chat")).toBe("Team Chat (Agent Native).app");
  expect(macAppBundleName("../../etc/Evil")).toBe("etcEvil (Agent Native).app");
  expect(macAppBundleName("日本語")).toBe("App (Agent Native).app");
});

it("generates a script that only relaunches Agent-Native with the app URL", async () => {
  const { macAppScript } = await import("./MacAppShortcuts.ts");
  const script = macAppScript("/Applications/Agent-Native.app", url);
  expect(script).toContain('set appPath to "/Applications/Agent-Native.app"');
  expect(script).toContain("/usr/bin/open -n");
  expect(script).toContain(`"--launcher-open-app=${url}"`);
});

it("opens a local Store app by its catalog ID", async () => {
  const { macAppScript } = await import("./MacAppShortcuts.ts");
  const script = macAppScript("/Applications/Agent-Native.app", "agentnative-app://open/figcraft");
  expect(script).toContain('"--launcher-open-app=agentnative-app://open/figcraft"');
});

it("passes the custom icon and normalized URL to the staged applet and can retry a failed build", async () => {
  await using home = await NodeFSP.mkdtempDisposable(NodePath.join(NodeOS.tmpdir(), "mac-app-"));
  const shortcuts = await account(home.path);
  const compiler = await import("./MacAppletCompiler.ts");
  const apps = NodePath.join(home.path, "Applications");
  const target = NodePath.join(apps, "Mail (Agent Native).app");
  const error = new Error("Compilation failed");
  vi.mocked(compiler.compileMacApplet)
    .mockRejectedValueOnce(error)
    .mockImplementationOnce(async (applet, script, icon) => {
      expect(NodePath.dirname(applet)).not.toBe(apps);
      expect(icon).toMatchObject({ name: "App", displayName: "Mail (Agent Native)", size: 1024 });
      expect(icon?.source()).toEqual({ filename: "icon.png", data: Buffer.from("icon bytes") });
      expect(icon?.fallbackSvg?.()).toBe(shortcuts.macAppIconSvg("Mail", url));
      await NodeFSP.mkdir(applet);
      await NodeFSP.writeFile(NodePath.join(applet, "script"), script);
    });

  const spec = {
    name: "Mail",
    url: "https://LABS.agent-native.com/mail-2",
    icon: `data:image/png;base64,${Buffer.from("icon bytes").toString("base64")}`,
  };
  await expect(shortcuts.installMacApp(spec)).rejects.toBe(error);
  expect(await NodeFSP.readdir(apps)).toEqual([]);
  await expect(shortcuts.installMacApp(spec)).resolves.toEqual({
    supported: true,
    installed: true,
  });
  expect(await NodeFSP.readFile(NodePath.join(target, "script"), "utf8")).toBe(
    shortcuts.macAppScript("/Applications/Agent-Native.app", url),
  );
  expect(await NodeFSP.readdir(apps)).toEqual([NodePath.basename(target)]);
});

it.runIf(NodeFS.existsSync("/usr/bin/osacompile"))(
  "installs, reports, refreshes and removes a standalone applet",
  async () => {
    await using home = await NodeFSP.mkdtempDisposable(NodePath.join(NodeOS.tmpdir(), "mac-app-"));
    const shortcuts = await account(home.path);
    const target = NodePath.join(home.path, "Applications", "Mail (Agent Native).app");

    expect(await shortcuts.macAppStatus("Mail", url)).toEqual({
      supported: true,
      installed: false,
    });
    expect(await shortcuts.installMacApp({ name: "Mail", url })).toEqual({
      supported: true,
      installed: true,
    });

    const plist = NodePath.join(target, "Contents", "Info.plist");
    const read = async (key: string) =>
      (await execFile("/usr/bin/plutil", ["-extract", key, "raw", plist])).stdout.trim();
    expect(await read("CFBundleName")).toBe("Mail (Agent Native)");
    expect(await read("CFBundleDisplayName")).toBe("Mail (Agent Native)");
    expect(await read("CFBundleIconFile")).toBe("App");
    expect(await read("CFBundleIconName")).toBe("App");
    await expect(
      NodeFSP.stat(NodePath.join(target, "Contents/Resources/App.icns")),
    ).resolves.toBeTruthy();
    const script = (await execFile("/usr/bin/osadecompile", [target])).stdout;
    expect(script).toContain(`--launcher-open-app=${url}`);

    expect(await shortcuts.macAppStatus("Mail", url)).toEqual({ supported: true, installed: true });
    expect((await shortcuts.macAppStatus("Mail", "https://other.example/mail")).installed).toBe(
      false,
    );

    // Installing again for the same app refreshes it instead of failing.
    await shortcuts.installMacApp({ name: "Mail", url });
    expect((await shortcuts.macAppStatus("Mail", url)).installed).toBe(true);

    expect(await shortcuts.removeMacApp("Mail")).toEqual({ supported: true, installed: false });
    await expect(NodeFSP.lstat(target)).rejects.toMatchObject({ code: "ENOENT" });
    expect(await shortcuts.removeMacApp("Mail")).toEqual({ supported: true, installed: false });
  },
);

it("leaves a different item at the same path alone", async () => {
  await using home = await NodeFSP.mkdtempDisposable(NodePath.join(NodeOS.tmpdir(), "mac-app-"));
  const shortcuts = await account(home.path);
  const target = NodePath.join(home.path, "Applications", "Mail (Agent Native).app");
  await NodeFSP.mkdir(target, { recursive: true });
  await NodeFSP.writeFile(NodePath.join(target, "mine.txt"), "keep");

  await expect(shortcuts.installMacApp({ name: "Mail", url })).rejects.toThrow("already exists");
  await expect(shortcuts.removeMacApp("Mail")).rejects.toThrow("left alone");
  expect((await shortcuts.macAppStatus("Mail", url)).installed).toBe(false);
  expect(await NodeFSP.readFile(NodePath.join(target, "mine.txt"), "utf8")).toBe("keep");
});

it("refuses an address that is not a web page", async () => {
  await using home = await NodeFSP.mkdtempDisposable(NodePath.join(NodeOS.tmpdir(), "mac-app-"));
  const shortcuts = await account(home.path);
  await expect(
    shortcuts.installMacApp({ name: "Mail", url: "file:///etc/passwd" }),
  ).rejects.toThrow("web address");
});

it("reports unsupported outside the installed Mac app", async () => {
  await using home = await NodeFSP.mkdtempDisposable(NodePath.join(NodeOS.tmpdir(), "mac-app-"));
  const shortcuts = await account(home.path, NodePath.join(home.path, "Elsewhere"));
  vi.stubEnv("AGENT_NATIVE_ISOLATED", "1");
  expect(await shortcuts.macAppStatus("Mail", url)).toEqual({ supported: false, installed: false });
  await expect(shortcuts.installMacApp({ name: "Mail", url })).rejects.toThrow("installed Mac app");
});

it.runIf(NodeFS.existsSync("/usr/bin/osacompile"))(
  "pins only the signed launcher for the right Store app",
  async () => {
    await using home = await NodeFSP.mkdtempDisposable(NodePath.join(NodeOS.tmpdir(), "mac-app-"));
    const shortcuts = await account(home.path);
    const dock = await import("./MacDock.ts");
    const target = NodePath.join(home.path, "Applications/Ghostty (Agent Native).app");
    const spec = { name: "Ghostty", url: "agentnative-app://open/ghostty" };
    await Promise.all([shortcuts.pinMacApp("ghostty", spec), shortcuts.pinMacApp("ghostty", spec)]);
    expect(dock.pinDockTile).toHaveBeenCalledWith(target);
    const script = (await execFile("/usr/bin/osadecompile", [target])).stdout;
    expect(script).toContain("--launcher-open-app=agentnative-app://open/ghostty");
    await expect(
      shortcuts.pinMacApp("zed", { ...spec, url: "agentnative-app://open/zed" }),
    ).rejects.toThrow("different app");
    await NodeFSP.writeFile(NodePath.join(target, "Contents/Resources/App.icns"), "changed");
    await expect(shortcuts.pinMacApp("ghostty", spec)).rejects.toThrow();
    expect(dock.pinDockTile).toHaveBeenCalledTimes(2);
  },
);

it("pins only the verified standalone T3 at its permanent path", async () => {
  await using home = await NodeFSP.mkdtempDisposable(NodePath.join(NodeOS.tmpdir(), "mac-app-"));
  const shortcuts = await account(home.path);
  const dock = await import("./MacDock.ts");
  const t3 = await import("./T3Shortcut.ts");
  const standalone = await import("./T3Standalone.ts");
  const compiler = await import("./MacAppletCompiler.ts");
  const target = NodePath.join(home.path, "Applications/T3 (Custom).app");
  vi.mocked(t3.standaloneAppPath).mockReturnValue(target);
  await expect(shortcuts.pinMacApp("t3")).rejects.toThrow("Install T3");
  vi.mocked(standalone.isT3Standalone).mockResolvedValue(true);
  vi.mocked(t3.standaloneAppPath).mockReturnValue(
    NodePath.join(home.path, "preview/T3 (Custom).app"),
  );
  await expect(shortcuts.pinMacApp("t3")).rejects.toThrow("Install T3");
  vi.mocked(t3.standaloneAppPath).mockReturnValue(target);
  vi.mocked(compiler.verifyMacApplet).mockResolvedValue({ stdout: "", stderr: "" });
  await shortcuts.pinMacApp("t3");
  expect(dock.pinDockTile).toHaveBeenCalledExactlyOnceWith(target);
  vi.stubEnv("AGENT_NATIVE_ISOLATED", "1");
  await expect(shortcuts.pinMacApp("t3")).rejects.toThrow("installed Mac app");
});
