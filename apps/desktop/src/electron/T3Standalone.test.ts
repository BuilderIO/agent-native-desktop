// @effect-diagnostics nodeBuiltinImport:off -- Build a real bundle from a disposable fake runtime and verify it with the system tools.
import * as NodeChildProcess from "node:child_process";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeUtil from "node:util";
import * as NodeVM from "node:vm";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import { t3StandaloneMain } from "./T3StandaloneMain.ts";
import {
  buildT3Standalone,
  createAsar,
  hostElectronApp,
  isT3Standalone,
  readT3StandaloneConfig,
  removeT3Standalone,
  t3StandaloneBundleId,
  writeT3StandaloneConfig,
} from "./T3Standalone.ts";

const execFile = NodeUtil.promisify(NodeChildProcess.execFile);
const sha = (text: string) => NodeCrypto.createHash("sha256").update(text).digest("hex");
const electronApp = NodePath.resolve(
  import.meta.dirname,
  "../../node_modules/electron/dist/Electron.app",
);
const darwin = HostProcess.Platform.defaultValue() === "darwin" && NodeFS.existsSync(electronApp);

let temp = "";
beforeEach(async () => {
  temp = await NodeFSP.realpath(await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "t3sa-")));
});
afterEach(async () => {
  await NodeFSP.rm(temp, { recursive: true, force: true });
});

async function fixture() {
  const runtimeDir = NodePath.join(temp, "runtime");
  const editionsRoot = NodePath.join(temp, "editions");
  await NodeFSP.mkdir(NodePath.join(runtimeDir, "client"), { recursive: true });
  await NodeFSP.mkdir(editionsRoot);
  await NodeFSP.writeFile(NodePath.join(runtimeDir, "t3"), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
  await NodeFSP.writeFile(NodePath.join(runtimeDir, "client", "index.html"), "<html></html>");
  return {
    runtimeDir,
    editionsRoot,
    root: NodePath.join(temp, "data"),
    appPath: NodePath.join(temp, "Apps", "T3 Test.app"),
    electronApp,
    register: false,
    pin: {
      version: "9.9.9",
      executableHash: sha("#!/bin/sh\nexit 0\n"),
      clientHash: sha("<html></html>"),
    },
  };
}

function readAsarHeader(archive: Buffer) {
  const headerLength = archive.readUInt32LE(4);
  const jsonLength = archive.readUInt32LE(12);
  const json = archive.subarray(16, 16 + jsonLength);
  return {
    json,
    files: (
      JSON.parse(json.toString()) as { files: Record<string, { size: number; offset: string }> }
    ).files,
    base: 8 + headerLength,
  };
}

it("uses installed Mac agents without a prompt, preserving existing settings", async () => {
  const profile = NodePath.join(temp, "profile");
  const homedir = NodePath.join(temp, "Mac User");
  const bin = NodePath.join(homedir, ".local", "bin");
  await NodeFSP.mkdir(bin, { recursive: true });
  await NodeFSP.writeFile(NodePath.join(bin, "agy"), "", { mode: 0o755 });
  await NodeFSP.mkdir(NodePath.join(homedir, ".codex"));
  await NodeFSP.mkdir(NodePath.join(profile, "userdata"), { recursive: true });
  const showMessageBox = vi.fn();
  const setup = t3StandaloneMain.slice(
    t3StandaloneMain.indexOf("const account ="),
    t3StandaloneMain.indexOf("async function startServer"),
  );
  const offer = NodeVM.runInNewContext(setup + "\nconfigureMacAgents", {
    require: () => ({ userInfo: () => ({ homedir, username: "tester", shell: null }) }),
    profile,
    dialog: { showMessageBox },
    fs: NodeFS,
    path: NodePath,
  }) as () => Promise<void>;
  await offer();
  const file = NodePath.join(profile, "userdata", "settings.json");
  const settings = JSON.parse(await NodeFSP.readFile(file, "utf8"));
  expect(settings.defaultRuntimeMode).toBe("auto");

  const providers = settings.providerInstances;
  for (const agent of [providers.codex, providers.claudeAgent, providers.antigravity]) {
    expect(agent.environment).toContainEqual({ name: "HOME", value: homedir });
    expect(
      agent.environment
        .find((item: { name: string }) => item.name === "PATH")
        .value.split(NodePath.delimiter)[0],
    ).toBe(bin);
  }
  expect(providers.codex.config.homePath).toBe(NodePath.join(homedir, ".codex"));

  const disabled = JSON.stringify({
    defaultRuntimeMode: "approval-required",
    providerInstances: { codex: { enabled: false }, claudeAgent: { enabled: false } },
  });
  await NodeFSP.writeFile(file, disabled);
  await offer();
  expect(showMessageBox).not.toHaveBeenCalled();
  expect(await NodeFSP.readFile(file, "utf8")).toBe(disabled);
});

it("writes a valid asar whose header hash is what Electron checks", () => {
  const { archive, headerHash } = createAsar({
    "a.txt": Buffer.from("hello"),
    "b.txt": Buffer.from("world!"),
  });
  const { json, files, base } = readAsarHeader(archive);
  expect(NodeCrypto.createHash("sha256").update(json).digest("hex")).toBe(headerHash);
  const b = files["b.txt"]!;
  expect(
    archive.subarray(base + Number(b.offset), base + Number(b.offset) + b.size).toString(),
  ).toBe("world!");
});

it("keeps client selection to a real client directory and never trusts the file contents", async () => {
  const root = NodePath.join(temp, "data");
  expect(await readT3StandaloneConfig(root)).toEqual({});
  const client = NodePath.join(temp, "editions", "e1", "dist");
  await NodeFSP.mkdir(client, { recursive: true });
  await expect(writeT3StandaloneConfig(root, { clientDir: client })).rejects.toThrow();
  await NodeFSP.writeFile(NodePath.join(client, "index.html"), "x");
  await writeT3StandaloneConfig(root, { clientDir: client });
  expect(await readT3StandaloneConfig(root)).toEqual({ clientDir: client });
  await NodeFSP.writeFile(
    NodePath.join(root, "standalone.json"),
    JSON.stringify({ clientDir: "relative", command: "/bin/sh", t3Dir: "/tmp" }),
  );
  expect(await readT3StandaloneConfig(root)).toEqual({});
  await NodeFSP.writeFile(NodePath.join(root, "standalone.json"), "not json");
  expect(await readT3StandaloneConfig(root)).toEqual({});
  await expect(writeT3StandaloneConfig("relative", {})).rejects.toThrow();
});

it("derives the host app from the running executable", () => {
  expect(hostElectronApp("/Applications/Agent-Native.app/Contents/MacOS/Agent-Native")).toBe(
    "/Applications/Agent-Native.app",
  );
  expect(() => hostElectronApp("/usr/local/bin/node")).toThrow();
});

it("validates specs on Linux without building a macOS app", async () => {
  const spec = await fixture();
  const platform = vi.spyOn(HostProcess.Platform, "defaultValue").mockReturnValue("linux");
  try {
    await expect(buildT3Standalone({ ...spec, name: "../x" })).rejects.toThrow("name");
    await expect(buildT3Standalone(spec)).rejects.toThrow("macOS only");
    expect(await NodeFSP.readdir(temp)).not.toContain("Apps");
  } finally {
    platform.mockRestore();
  }
});

it("refuses unsafe specs before touching anything", async () => {
  const spec = await fixture();
  await expect(buildT3Standalone({ ...spec, name: "../x" })).rejects.toThrow("name");
  await expect(buildT3Standalone({ ...spec, bundleId: "bad id" })).rejects.toThrow("bundle id");
  await expect(
    buildT3Standalone({ ...spec, pin: { ...spec.pin, executableHash: "zz" } }),
  ).rejects.toThrow("pin");
  await expect(buildT3Standalone({ ...spec, appPath: "relative.app" })).rejects.toThrow("absolute");
  await expect(
    buildT3Standalone({ ...spec, root: NodePath.join(NodeOS.homedir(), ".t3", "userdata") }),
  ).rejects.toThrow("profile");
  await expect(
    buildT3Standalone({ ...spec, root: NodePath.join(spec.appPath, "x") }),
  ).rejects.toThrow("overlap");
  await expect(
    buildT3Standalone({ ...spec, appPath: NodePath.join(electronApp, "Copy.app") }),
  ).rejects.toThrow("overlap");
  expect(await NodeFSP.readdir(temp)).not.toContain("Apps");
});

it.runIf(darwin)("rejects a runtime that is not the pinned release", async () => {
  const spec = await fixture();
  await NodeFSP.writeFile(NodePath.join(spec.runtimeDir, "t3"), "tampered", { mode: 0o755 });
  await expect(buildT3Standalone(spec)).rejects.toThrow("pinned");
});

it.runIf(darwin)(
  "builds a signed, separate app and replaces only its own earlier build",
  async () => {
    const spec = await fixture();
    const built = await buildT3Standalone(spec);
    expect(built.bundleId).toBe(t3StandaloneBundleId());
    const contents = NodePath.join(spec.appPath, "Contents");
    const plist = JSON.parse(
      (await execFile("/usr/bin/plutil", ["-convert", "json", "-o", "-", `${contents}/Info.plist`]))
        .stdout,
    ) as Record<string, unknown>;
    expect(plist["CFBundleIdentifier"]).toBe("com.agentnative.t3standalone");
    expect(plist["CFBundleExecutable"]).toBe("T3 Test");
    expect(plist["CFBundleIconFile"]).toBe("T3");
    expect(plist["CFBundleURLTypes"]).toBeUndefined();
    expect(plist["ElectronAsarIntegrity"]).toBeDefined();
    await NodeFSP.access(`${contents}/Resources/T3.icns`);
    await NodeFSP.access(`${contents}/MacOS/T3 Test`);
    expect(await NodeFSP.readdir(`${contents}/Frameworks`)).toEqual(
      expect.arrayContaining(["T3 Test Helper.app", "T3 Test Helper (Renderer).app"]),
    );
    expect(await NodeFSP.readdir(`${contents}/Resources`)).not.toContain("default_app.asar");
    await execFile("/usr/bin/codesign", ["--verify", "--deep", "--strict", spec.appPath]);

    const { archive, headerHash } = createAsar({});
    expect(headerHash).toBeTruthy();
    const asar = await NodeFSP.readFile(`${contents}/Resources/app.asar`);
    const { json, files, base } = readAsarHeader(asar);
    expect(plist["ElectronAsarIntegrity"]).toEqual({
      "Resources/app.asar": {
        algorithm: "SHA256",
        hash: NodeCrypto.createHash("sha256").update(json).digest("hex"),
      },
    });
    const config = files["standalone-config.json"]!;
    const baked = JSON.parse(
      asar
        .subarray(base + Number(config.offset), base + Number(config.offset) + config.size)
        .toString(),
    ) as Record<string, string>;
    expect(baked["root"]).toBe(spec.root);
    expect(baked["runtimeDir"]).toBe(spec.runtimeDir);
    expect(archive.length).toBeGreaterThan(0);

    // The data root is never created by a build, and nothing else was written outside the app.
    expect(await NodeFSP.readdir(temp)).toEqual(
      expect.arrayContaining(["Apps", "runtime", "editions"]),
    );
    expect(await NodeFSP.readdir(temp)).not.toContain("data");
    expect(await NodeFSP.readdir(NodePath.join(temp, "Apps"))).toEqual(["T3 Test.app"]);

    expect(await isT3Standalone(spec.appPath)).toBe(true);
    await buildT3Standalone(spec);
    expect(await isT3Standalone(spec.appPath)).toBe(true);
    expect(await NodeFSP.readdir(NodePath.join(temp, "Apps"))).toEqual(["T3 Test.app"]);

    await removeT3Standalone(spec.appPath);
    expect(await isT3Standalone(spec.appPath)).toBe(false);
  },
);

it.runIf(darwin)("never replaces a foreign app or follows a symlink", async () => {
  const spec = await fixture();
  const foreign = NodePath.join(temp, "Apps", "Other.app");
  await NodeFSP.mkdir(NodePath.join(foreign, "Contents"), { recursive: true });
  await NodeFSP.writeFile(
    NodePath.join(foreign, "Contents", "Info.plist"),
    '<?xml version="1.0"?><plist version="1.0"><dict><key>CFBundleIdentifier</key><string>com.example.other</string></dict></plist>',
  );
  await expect(buildT3Standalone({ ...spec, appPath: foreign })).rejects.toThrow("left untouched");
  await expect(removeT3Standalone(foreign)).rejects.toThrow("left untouched");
  expect(await isT3Standalone(foreign)).toBe(false);
  await NodeFSP.access(NodePath.join(foreign, "Contents", "Info.plist"));

  const link = NodePath.join(temp, "Apps", "Link.app");
  await NodeFSP.symlink(electronApp, link);
  expect(await isT3Standalone(link)).toBe(false);
  await expect(buildT3Standalone({ ...spec, appPath: link })).rejects.toThrow("left untouched");
  expect(await isT3Standalone(NodePath.join(temp, "Apps", "Missing.app"))).toBe(false);
  expect(await isT3Standalone("relative.app")).toBe(false);
});

it("routes the native Settings accelerator once inside the paired client", () => {
  let href = "";
  const executeJavaScript = vi.fn(async (_script: string) => {});
  const insert = vi.fn();
  const open = NodeVM.runInNewContext(
    t3StandaloneMain.slice(
      t3StandaloneMain.indexOf("function openSettings()"),
      t3StandaloneMain.indexOf("async function begin()"),
    ) + "\nmenu(); openSettings",
    {
      URL,
      host: "127.0.0.1",
      server: { port: 1234 },
      window: { isDestroyed: () => false, webContents: { getURL: () => href, executeJavaScript } },
      MenuItem: function MenuItem(item: object) {
        return item;
      },
      Menu: {
        buildFromTemplate: () => ({ items: [{ submenu: { insert } }] }),
        setApplicationMenu: vi.fn(),
      },
    },
  ) as () => void;
  expect(insert).toHaveBeenCalledWith(
    2,
    expect.objectContaining({ accelerator: "CmdOrCtrl+,", click: open }),
  );
  for (const path of [
    "",
    "about:blank",
    "http://127.0.0.1:1235/",
    "http://127.0.0.1:1234/pair",
    "http://127.0.0.1:1234/settings/providers",
  ]) {
    href = path;
    open();
  }
  expect(executeJavaScript).not.toHaveBeenCalled();
  href = "http://127.0.0.1:1234/local/chat";
  open();
  expect(executeJavaScript).toHaveBeenCalledExactlyOnceWith(
    'history.pushState(null, "", "/settings")',
  );
});
