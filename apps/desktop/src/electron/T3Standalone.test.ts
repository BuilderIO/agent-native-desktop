// oxlint-disable effecttsgo/node-builtin-import -- Build a real bundle from a disposable fake runtime and verify it with the system tools.
import * as NodeChildProcess from "node:child_process";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as NodeCrypto from "node:crypto";
import * as NodeEvents from "node:events";
import * as NodeNet from "node:net";
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeUtil from "node:util";
import * as NodeVM from "node:vm";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import * as bundleCommands from "./T3BundleCommand.ts";
import { runBundleCommand, withBundleDeadline } from "./T3BundleCommand.ts";
import { t3StandaloneMain } from "./T3StandaloneMain.ts";
import {
  buildT3Standalone,
  createAsar,
  hostElectronApp,
  isT3Standalone,
  readT3StandaloneConfig,
  removeT3Standalone,
  signT3Bundle,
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

it("pins the local certificate across rebuilds and falls back only when unconfigured", async () => {
  const run = vi.spyOn(bundleCommands, "runBundleCommand");
  const cert = "A".repeat(40);
  const bundle = "Test.app";
  const id = "org.example.test";
  try {
    vi.stubEnv("AGENT_NATIVE_CODESIGN_IDENTITY", undefined);
    run.mockResolvedValue({ stdout: "", stderr: "" });
    run.mockResolvedValueOnce({
      stdout: `  1) ${cert} "Agent Native Local"\n`,
      stderr: "",
    });
    await signT3Bundle(bundle, id);
    expect(run).toHaveBeenCalledWith("/usr/bin/codesign", [
      "--force",
      "--deep",
      "--sign",
      cert,
      "--identifier",
      id,
      "--requirements",
      `=designated => identifier "${id}" and certificate leaf[subject.CN] = "Agent Native Local" and certificate leaf = H"${cert}"`,
      bundle,
    ]);
    await signT3Bundle(bundle, id);
    expect(run).toHaveBeenNthCalledWith(5, "/usr/bin/codesign", [
      "--force",
      "--deep",
      "--sign",
      "-",
      "--identifier",
      id,
      bundle,
    ]);
    run.mockClear();
    run.mockRejectedValueOnce(new Error("timeout"));
    await signT3Bundle(bundle, id);
    expect(run).toHaveBeenCalledWith("/usr/bin/codesign", [
      "--force",
      "--deep",
      "--sign",
      "-",
      "--identifier",
      id,
      bundle,
    ]);
    vi.stubEnv("AGENT_NATIVE_CODESIGN_IDENTITY", "Missing");
    await expect(signT3Bundle(bundle, id)).rejects.toThrow("unavailable");
  } finally {
    run.mockRestore();
    vi.unstubAllEnvs();
  }
});

it("terminates a stalled packaging helper so the next sync can run", async () => {
  const run = () => runBundleCommand(process.execPath, ["-e", "setTimeout(() => {}, 5000)"]);
  await expect(withBundleDeadline(run, 50)).rejects.toMatchObject({ name: "AbortError" });
  await expect(runBundleCommand(process.execPath, ["-e", ""])).resolves.toMatchObject({
    stdout: "",
  });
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
    expect(plist["CFBundleIdentifier"]).toBe(t3StandaloneBundleId());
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

it.runIf(darwin)(
  "offers an explicit reinstall for earlier shells but keeps their shortcuts",
  async () => {
    const { appPath } = await fixture();
    const contents = NodePath.join(appPath, "Contents");
    await NodeFSP.mkdir(contents, { recursive: true });
    await NodeFSP.writeFile(
      NodePath.join(contents, "Info.plist"),
      JSON.stringify({ CFBundleIdentifier: t3StandaloneBundleId(), T3StandaloneBuild: "0.1.16" }),
    );
    expect(await isT3Standalone(appPath)).toBe(false);
    expect(await isT3Standalone(appPath, undefined, "include-legacy")).toBe(true);
  },
);

it.runIf(darwin)(
  "recognises an installed earlier build by bundle ID, marker and executable, and nothing looser",
  async () => {
    const { appPath } = await fixture();
    const plist = NodePath.join(appPath, "Contents", "Info.plist");
    await NodeFSP.mkdir(NodePath.dirname(plist), { recursive: true });
    const base = {
      CFBundleIdentifier: t3StandaloneBundleId(),
      CFBundleExecutable: "T3 (Custom)",
      T3StandaloneBuild: "0.1.16",
    };
    const check = async (info: Record<string, unknown>) => {
      await NodeFSP.writeFile(plist, JSON.stringify(info));
      return isT3Standalone(appPath);
    };
    expect(await check(base)).toBe(true);
    expect(await check({ ...base, T3StandaloneBuild: "0.1.2" })).toBe(true);
    expect(await check({ ...base, T3StandaloneBuild: "9.0.0" })).toBe(false);
    expect(await check({ ...base, T3StandaloneBuild: "latest" })).toBe(false);
    expect(await check({ ...base, CFBundleExecutable: "Other" })).toBe(false);
    expect(await check({ ...base, CFBundleIdentifier: "com.example.other" })).toBe(false);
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

it.runIf(HostProcess.Platform.defaultValue() !== "win32")(
  "reopens the saved edition and Undo on the same standalone process and origin",
  async () => {
    const { runtimeDir, editionsRoot, root, pin } = await fixture();
    const first = NodePath.join(editionsRoot, "edition-aaaaaa", "dist");
    const second = NodePath.join(editionsRoot, "edition-bbbbbb", "dist");
    for (const [client, label] of [
      [first, "Inbox"],
      [second, "Inbox + Sidebar"],
    ] as const) {
      await NodeFSP.mkdir(client, { recursive: true });
      await NodeFSP.writeFile(NodePath.join(client, "index.html"), label);
    }
    // The pinned server resolves client/index.html beside its executable on each request.
    const executable = `#!${process.execPath}
const port = Number(process.argv.at(-1));
require("node:http").createServer((_, res) => {
  res.end(require("node:fs").readFileSync(__dirname + "/client/index.html"));
}).listen(port, "127.0.0.1", () => console.log("Pairing URL: http://127.0.0.1:" + port + "/pair#token=fixture"));
`;
    await NodeFSP.writeFile(NodePath.join(runtimeDir, "t3"), executable);
    await NodeFSP.mkdir(NodePath.join(root, "profile/userdata"), { recursive: true });
    await NodeFSP.writeFile(NodePath.join(root, "profile/userdata/settings.json"), "{}");
    await writeT3StandaloneConfig(root, { clientDir: first });
    const reload = vi.fn();
    const focus = vi.fn();
    const app = new NodeEvents.EventEmitter();
    const ready = Promise.withResolvers<string>();
    const run = NodeVM.runInNewContext(
      t3StandaloneMain.slice(
        t3StandaloneMain.indexOf("function inside("),
        t3StandaloneMain.indexOf("function openWindow()"),
      ) +
        `\n
      function begin() {
        return startServer().then((started) => {
          server = started;
          const origin = "http://" + host + ":" + server.port;
          window = {focus, isMinimized: () => false, isDestroyed: () => false, webContents: {getURL: () => origin, reloadIgnoringCache: reload}};
          ready.resolve(origin);
        }, ready.reject);
      }\n` +
        t3StandaloneMain.slice(t3StandaloneMain.indexOf("if (!app.requestSingleInstanceLock()")) +
        "\n({ stop: () => server.stop() })",
      {
        app: Object.assign(app, {
          requestSingleInstanceLock: () => true,
          whenReady: () => Promise.resolve(),
        }),
        require: () => ({ userInfo: () => ({ homedir: root }) }),
        process: new NodeEvents.EventEmitter(),
        host: "127.0.0.1",
        profile: NodePath.join(root, "profile"),
        workspace: NodePath.join(root, "workspace"),
        temp: NodePath.join(root, "tmp"),
        baked: { runtimeDir, editionsRoot, root, ...pin, executableHash: sha(executable) },
        crypto: NodeCrypto,
        fs: NodeFS,
        path: NodePath,
        childProcess: NodeChildProcess,
        net: NodeNet,
        setTimeout,
        clearTimeout,
        URL,
        reload,
        focus,
        ready,
      },
    ) as { stop: () => Promise<void> };
    const origin = await ready.promise;
    try {
      // oxlint-disable-next-line effecttsgo/global-fetch -- Read the live loopback fixture across edition switches.
      const read = async () => (await fetch(origin)).text();
      const reopen = async (event: string) => {
        await app.listeners(event)[0]!();
      };
      expect(await read()).toBe("Inbox");
      await writeT3StandaloneConfig(root, { clientDir: second });
      expect(await read()).toBe("Inbox");
      await Promise.all([reopen("second-instance"), reopen("activate")]);
      expect(await read()).toBe("Inbox + Sidebar");
      await writeT3StandaloneConfig(root, { clientDir: NodePath.join(runtimeDir, "client") });
      await reopen("activate");
      expect(await read()).toBe("Inbox + Sidebar");
      await NodeFSP.writeFile(NodePath.join(root, "standalone.json"), "[]");
      await reopen("activate");
      expect(await read()).toBe("Inbox + Sidebar");
      expect(reload).toHaveBeenCalledTimes(1);
      await writeT3StandaloneConfig(root, { clientDir: first });
      await reopen("activate");
      expect(await read()).toBe("Inbox");
      await writeT3StandaloneConfig(root, {});
      await reopen("activate");
      expect(await read()).toBe("<html></html>");
      await writeT3StandaloneConfig(root, { clientDir: second });
      await reopen("second-instance");
      expect(await read()).toBe("Inbox + Sidebar");
      expect(reload).toHaveBeenCalledTimes(4);
      expect(focus).toHaveBeenCalled();
      expect(await NodeFSP.readFile(NodePath.join(runtimeDir, "client/index.html"), "utf8")).toBe(
        "<html></html>",
      );
    } finally {
      await run.stop();
    }
  },
);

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

const load = (root: string) =>
  NodeVM.runInNewContext(
    t3StandaloneMain.slice(
      t3StandaloneMain.indexOf("function loopbackPort("),
      t3StandaloneMain.indexOf("function safeExternal("),
    ) + "\nloopbackPort",
    {
      net: NodeNet,
      fs: NodeFS,
      path: NodePath,
      host: "127.0.0.1",
      baked: { root },
      Number,
      JSON,
      Error,
    },
  ) as () => Promise<number>;

it("standalone server reuses the same origin across relaunches", async () => {
  const root = await NodeFSP.mkdtemp(NodePath.join(temp, "port-"));
  const first = await load(root)();
  expect(await load(root)()).toBe(first);
});

it("standalone server adopts the origin an older bundle left in userData", async () => {
  const root = await NodeFSP.mkdtemp(NodePath.join(temp, "port-"));
  const free = await load(await NodeFSP.mkdtemp(NodePath.join(temp, "port-")))();
  await NodeFSP.mkdir(
    NodePath.join(root, "electron/IndexedDB", `http_127.0.0.1_${free}.indexeddb.leveldb`),
    { recursive: true },
  );
  expect(await load(root)()).toBe(free);
});

it("a busy port never permanently relocates the standalone profile", async () => {
  const root = await NodeFSP.mkdtemp(NodePath.join(temp, "port-"));
  const taken = NodeNet.createServer();
  await new Promise<void>((resolve) => taken.listen(0, "127.0.0.1", resolve));
  const port = (taken.address() as NodeNet.AddressInfo).port;
  await NodeFSP.writeFile(NodePath.join(root, "server-port.json"), JSON.stringify({ port }));
  try {
    expect(await load(root)()).not.toBe(port);
  } finally {
    await new Promise<void>((resolve) => taken.close(() => resolve()));
  }
  expect(await load(root)()).toBe(port);
});

it("clears the macOS traffic-light inset in fullscreen and restores it on exit", () => {
  let fullscreen = false;
  let destroyed = false;
  const insertedCss: string[] = [];
  const executedScripts: string[] = [];
  const winEvents = new NodeEvents.EventEmitter();
  const contentEvents = new NodeEvents.EventEmitter();
  const fakeContents = Object.assign(contentEvents, {
    insertCSS: vi.fn((css: string) => {
      insertedCss.push(css);
      return Promise.resolve("key");
    }),
    executeJavaScript: vi.fn((script: string) => {
      executedScripts.push(script);
      return Promise.resolve();
    }),
    setWindowOpenHandler: vi.fn(),
    isDestroyed: () => destroyed,
    session: {
      setPermissionCheckHandler: vi.fn(),
      setPermissionRequestHandler: vi.fn(),
    },
  });
  const fakeWindow = Object.assign(winEvents, {
    webContents: fakeContents,
    isFullScreen: () => fullscreen,
    isDestroyed: () => destroyed,
    show: vi.fn(),
  });
  const openWindow = NodeVM.runInNewContext(
    "let window;\n" +
      t3StandaloneMain.slice(
        t3StandaloneMain.indexOf("function openWindow()"),
        t3StandaloneMain.indexOf("async function pair("),
      ) +
      "\nopenWindow",
    {
      BrowserWindow: function BrowserWindow() {
        return fakeWindow;
      },
      baked: { name: "T3" },
      path: NodePath,
      __dirname: "/tmp/t3-standalone",
      host: "127.0.0.1",
      server: { port: 1234 },
      safeExternal: () => null,
      shell: { openExternal: vi.fn() },
      URL,
    },
  ) as () => typeof fakeWindow;

  openWindow();
  contentEvents.emit("dom-ready");
  expect(insertedCss).toHaveLength(1);
  expect(insertedCss[0]).toContain(
    'html:not([data-window-fullscreen]) [data-slot="sidebar-wrapper"] { --workspace-controls-left: 90px; }',
  );
  expect(executedScripts.at(-1)).toContain('removeAttribute("data-window-fullscreen")');

  fullscreen = true;
  winEvents.emit("enter-full-screen");
  expect(executedScripts.at(-1)).toContain('setAttribute("data-window-fullscreen"');

  // Reloading while already in fullscreen must keep the corner inset immediately on dom-ready.
  contentEvents.emit("dom-ready");
  expect(executedScripts.at(-1)).toContain('setAttribute("data-window-fullscreen"');

  fullscreen = false;
  winEvents.emit("leave-full-screen");
  expect(executedScripts.at(-1)).toContain('removeAttribute("data-window-fullscreen")');

  const countBeforeDestroy = executedScripts.length;
  destroyed = true;
  winEvents.emit("enter-full-screen");
  expect(executedScripts).toHaveLength(countBeforeDestroy);
});
