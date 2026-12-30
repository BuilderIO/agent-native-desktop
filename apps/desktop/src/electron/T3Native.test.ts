// oxlint-disable effecttsgo/node-builtin-import -- Test the packaged app directory and archive layout.
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as NodeCrypto from "node:crypto";
import * as NodeEvents from "node:events";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import * as NodeOS from "node:os";
import * as NodeVM from "node:vm";
import { expect, it, vi } from "vite-plus/test";
import * as bundleCommands from "./T3BundleCommand.ts";
import { nativeArchive, nativeBuild, stageNativeT3 } from "./T3Native.ts";
import { buildT3Standalone, isT3Standalone, t3StandaloneBundleId } from "./T3Standalone.ts";

function fixture() {
  const boot = Buffer.from('require("./main.cjs")');
  const main = Buffer.from('current: "t3code-v2"');
  const pkg = Buffer.from('{"name":"t3code"}');
  const desktop = {
    files: {
      "boot.cjs": { offset: "0", size: boot.length },
      "main.cjs": { offset: String(boot.length), size: main.length },
      "preload.cjs": { offset: "0", size: 5 },
    },
  };
  const apps = {
    files: {
      desktop: { files: { "dist-electron": desktop } },
      server: { files: { dist: { files: { client: { files: {} } } } } },
    },
  };
  const json = Buffer.from(
    JSON.stringify({
      files: {
        "package.json": { offset: String(boot.length + main.length), size: pkg.length },
        apps,
      },
    }),
  );
  const prefix = Buffer.alloc(16);
  prefix.writeUInt32LE(json.length + 8, 4);
  prefix.writeUInt32LE(json.length, 12);
  return Buffer.concat([prefix, json, boot, main, pkg]);
}
it("retains upstream preload and boot, scopes M2 data and includes the kept client", async () => {
  await using dir = await NodeFSP.mkdtempDisposable(
    NodePath.join(NodeOS.tmpdir(), "native-edition-"),
  );
  await NodeFSP.writeFile(NodePath.join(dir.path, "index.html"), "custom");
  const stock = await nativeArchive(fixture(), dir.path, undefined, "/fixture/Agent-Native.app");
  expect(stock.archive.toString()).not.toContain("--launcher-update-t3");
  const { archive, headerHash } = await nativeArchive(
    fixture(),
    dir.path,
    dir.path,
    "/fixture/Agent-Native.app",
  );
  const header = archive.subarray(16, 16 + archive.readUInt32LE(12));
  expect(NodeCrypto.createHash("sha256").update(header).digest("hex")).toBe(headerHash);
  const rootFiles = JSON.parse(header.toString()).files;
  const apps = rootFiles.apps.files;
  const desktop = apps.desktop.files["dist-electron"].files;
  expect(desktop["preload.cjs"].size).toBe(5);
  const read = (node: { offset: string; size: number }) => {
    const start = 8 + archive.readUInt32LE(4) + Number(node.offset);
    return archive.subarray(start, start + node.size).toString();
  };
  expect(JSON.parse(read(rootFiles["package.json"])).name).toBe("agent-native-t3-custom");
  const boot = read(desktop["boot.cjs"]);
  expect(boot).toContain(NodePath.join(dir.path, "profile"));
  expect(boot).toContain("--launcher-update-t3");
  expect(boot).toContain("t3code://app");
  expect(boot).toContain("/fixture/Agent-Native.app");
  expect(boot).toContain('require("./main.cjs")');
  expect(boot).toContain(JSON.stringify(NodePath.join(dir.path, "startup.ndjson")));
  expect(boot).not.toContain(NodePath.join(dir.path, "profile", "startup.ndjson"));
  expect(read(desktop["main.cjs"])).toContain("agent-native-t3-custom");
  expect(read(apps.server.files.dist.files.client.files["index.html"])).toBe("custom");
  await NodeFSP.symlink(dir.path, NodePath.join(dir.path, "outside"));
  await expect(nativeArchive(fixture(), dir.path, dir.path)).rejects.toThrow("regular files");
});

it("runs a kept edition's own server in place of the release's", async () => {
  await using dir = await NodeFSP.mkdtempDisposable(
    NodePath.join(NodeOS.tmpdir(), "native-server-"),
  );
  const client = NodePath.join(dir.path, "dist");
  await NodeFSP.mkdir(client);
  await NodeFSP.mkdir(NodePath.join(dir.path, "server"));
  await NodeFSP.writeFile(NodePath.join(client, "index.html"), "custom");
  await NodeFSP.writeFile(NodePath.join(dir.path, "server", "bin.mjs"), "modded server");
  const { archive } = await nativeArchive(fixture(), dir.path, client, "/fixture/Agent-Native.app");
  const header = JSON.parse(archive.subarray(16, 16 + archive.readUInt32LE(12)).toString());
  const dist = header.files.apps.files.server.files.dist.files;
  const start = 8 + archive.readUInt32LE(4) + Number(dist["bin.mjs"].offset);
  expect(archive.subarray(start, start + dist["bin.mjs"].size).toString()).toBe("modded server");
  expect(dist.client.files["index.html"]).toBeDefined();
});

it("keeps Finder CLI discovery and full titlebar hit targets on every native rebuild", async () => {
  const app = new NodeEvents.EventEmitter();
  const env = { PATH: "/preferred:/usr/bin:/bin", T3CODE_HOME: "" };
  await using dir = await NodeFSP.mkdtempDisposable(NodePath.join(NodeOS.tmpdir(), "t3-boot-"));
  await NodeFSP.writeFile(NodePath.join(dir.path, "index.html"), "two mods");
  for (const edition of [undefined, dir.path]) {
    const { archive } = await nativeArchive(
      fixture(),
      "/fixture/custom",
      edition,
      "/fixture/Agent-Native.app",
    );
    const header = JSON.parse(archive.subarray(16, 16 + archive.readUInt32LE(12)).toString());
    const entry = header.files.apps.files.desktop.files["dist-electron"].files["boot.cjs"];
    const start = 8 + archive.readUInt32LE(4) + Number(entry.offset);
    NodeVM.runInNewContext(archive.subarray(start, start + entry.size).toString(), {
      process: { env },
      require: (id: string) => {
        if (id === "node:os") return { userInfo: () => ({ homedir: "/fixture/account" }) };
        if (id === "electron") return { app };
        if (id === "./main.cjs") return;
        throw new Error("Fixture has no file access");
      },
    });
    expect(env.T3CODE_HOME).toBe("/fixture/custom/profile");
    expect(env.PATH.split(":")[0]).toBe("/preferred");
    for (const folder of [".local/bin", ".bun/bin", ".volta/bin", ".cargo/bin"]) {
      expect(env.PATH.split(":").filter((p) => p === "/fixture/account/" + folder)).toHaveLength(1);
    }
    const css: string[] = [];
    let url = "https://unrelated.example/";
    const webContents = Object.assign(new NodeEvents.EventEmitter(), {
      getURL: () => url,
      insertCSS: async (value: string) => css.push(value),
    });
    app.emit("browser-window-created", {}, { webContents });
    webContents.emit("dom-ready");
    expect(css).toEqual([]);
    url = "t3code://app/";
    webContents.emit("dom-ready");
    expect(css).toHaveLength(1);
    expect(css[0]).toContain("[data-workspace-titlebar-controls] *");
    expect(css[0]).toContain("no-drag !important");
    app.removeAllListeners();
  }
});

it.runIf(HostProcess.Platform.defaultValue() === "darwin")(
  "recognizes native installs without the standalone shell marker",
  async () => {
    await using dir = await NodeFSP.mkdtempDisposable(
      NodePath.join(NodeOS.tmpdir(), "native-installed-"),
    );
    const app = NodePath.join(dir.path, "T3 (Custom).app");
    const contents = NodePath.join(app, "Contents");
    await NodeFSP.mkdir(contents, { recursive: true });
    const plist = NodePath.join(contents, "Info.plist");
    const info = {
      CFBundleIdentifier: t3StandaloneBundleId(),
      T3StandaloneBuild: "0.1.16",
      T3NativeDesktop: nativeBuild,
    };
    for (const T3Edition of ["stock", "edition-aaaaaa"]) {
      await NodeFSP.writeFile(plist, JSON.stringify({ ...info, T3Edition }));
      expect(await isT3Standalone(app)).toBe(true);
    }
    await NodeFSP.writeFile(plist, JSON.stringify({ ...info, T3NativeDesktop: "1" }));
    expect(await isT3Standalone(app)).toBe(false);
    expect(await isT3Standalone(app, undefined, "include-legacy")).toBe(true);
    await NodeFSP.writeFile(
      plist,
      JSON.stringify({ ...info, CFBundleIdentifier: "com.example.other" }),
    );
    expect(await isT3Standalone(app)).toBe(false);
  },
);

const zip = process.env.T3_TEST_DESKTOP_ZIP;
// The native integration fixture is a verified macOS release supplied by the packaging job.
it.skipIf(!zip || HostProcess.Platform.defaultValue() !== "darwin")(
  "builds and reopens a pinned native desktop bundle",
  async () => {
    await using dir = await NodeFSP.mkdtempDisposable(
      NodePath.join(NodeOS.tmpdir(), "native-test-"),
    );
    const root = NodePath.join(dir.path, "data");
    const cache = NodePath.join(root, "desktop-cache");
    await NodeFSP.mkdir(cache, { recursive: true });
    await NodeFSP.copyFile(zip!, NodePath.join(cache, NodePath.basename(zip!)));
    const appPath = NodePath.join(dir.path, "T3 (Custom).app");
    const spec = {
      appPath,
      root,
      electronApp: NodePath.join(dir.path, "Host.app"),
      runtimeDir: dir.path,
      editionsRoot: dir.path,
      native: { clientDir: undefined },
      register: false,
    };
    await buildT3Standalone(spec);
    expect(await isT3Standalone(appPath)).toBe(true);
    const file = NodePath.join(appPath, "Contents", "MacOS", "T3 (Custom)");
    const inode = (await NodeFSP.stat(file)).ino;
    await buildT3Standalone(spec);
    expect((await NodeFSP.stat(file)).ino).toBe(inode);
  },
);

it("pins the profile-local app to private Electron and provider data on cold launch", async () => {
  await using dir = await NodeFSP.mkdtempDisposable(NodePath.join(NodeOS.tmpdir(), "t3-qa-"));
  await NodeFSP.writeFile(NodePath.join(dir.path, "index.html"), "custom");
  const { archive } = await nativeArchive(
    fixture(),
    dir.path,
    dir.path,
    "/fixture/Agent-Native.app",
    "com.agentnative.t3standalone.qa123",
  );
  const header = JSON.parse(archive.subarray(16, 16 + archive.readUInt32LE(12)).toString());
  const entry = header.files.apps.files.desktop.files["dist-electron"].files["boot.cjs"];
  const start = 8 + archive.readUInt32LE(4) + Number(entry.offset);
  const boot = archive.subarray(start, start + Number(entry.size)).toString();
  expect(archive.toString()).toContain("com.agentnative.t3standalone.qa123");
  expect(boot).not.toContain("--launcher-update-t3");
  const env = {};
  const paths = new Map<string, string>();
  NodeVM.runInNewContext(boot, {
    process: { env },
    require: (id: string) => {
      if (id === "./main.cjs") return;
      if (id === "node:fs") return { writeFileSync: () => {}, appendFileSync: () => {} };
      expect(id).toBe("electron");
      return {
        app: {
          on: () => {},
          once: () => {},
          setPath: (key: string, value: string) => paths.set(key, value),
        },
      };
    },
  });
  expect(paths.get("userData")).toBe(dir.path);
  expect(paths.get("sessionData")).toBe(dir.path);
  expect(env).toMatchObject({
    HOME: dir.path,
    CODEX_HOME: NodePath.join(dir.path, ".codex"),
    T3CODE_HOME: NodePath.join(dir.path, "profile"),
  });
});

it("records bounded, redacted startup breadcrumbs until the window loads the local server", async () => {
  await using dir = await NodeFSP.mkdtempDisposable(NodePath.join(NodeOS.tmpdir(), "t3-trace-"));
  const { archive } = await nativeArchive(
    fixture(),
    dir.path,
    undefined,
    "/fixture/Agent-Native.app",
    "com.agentnative.t3standalone.qa123",
  );
  const header = JSON.parse(archive.subarray(16, 16 + archive.readUInt32LE(12)).toString());
  const entry = header.files.apps.files.desktop.files["dist-electron"].files["boot.cjs"];
  const start = 8 + archive.readUInt32LE(4) + Number(entry.offset);
  const boot = archive.subarray(start, start + Number(entry.size)).toString();
  const file = NodePath.join(dir.path, "startup.ndjson");

  function launch(failWrites = false) {
    const lines: string[] = [];
    const app = Object.assign(new NodeEvents.EventEmitter(), { setPath: () => {} });
    const timers = { interval: () => {}, timeout: () => {}, cleared: [] as string[] };
    let clock = 1_000;
    const write = (path: string, line: string) => {
      expect(path).toBe(file);
      if (failWrites) throw new Error("disk full");
      if (line) lines.push(line);
    };
    NodeVM.runInNewContext(boot, {
      process: { env: {} },
      URL,
      Date: { now: () => clock },
      setInterval: (fn: () => void) => ((timers.interval = fn), "heartbeat"),
      setTimeout: (fn: () => void) => ((timers.timeout = fn), "timeout"),
      clearInterval: (id: string) => timers.cleared.push(id),
      clearTimeout: (id: string) => timers.cleared.push(id),
      require: (id: string) => {
        if (id === "./main.cjs") return;
        if (id === "node:fs")
          return { writeFileSync: write, appendFileSync: write, writeFile: () => {} };
        expect(id).toBe("electron");
        return { app };
      },
    });
    const tick = (ms: number) => {
      clock += ms;
      timers.interval();
    };
    const window = () => {
      const contents = Object.assign(new NodeEvents.EventEmitter(), {
        url: "",
        getURL: (): string => contents.url,
      });
      const win = Object.assign(new NodeEvents.EventEmitter(), { webContents: contents });
      app.emit("browser-window-created", {}, win);
      return { win, contents };
    };
    const events = () => lines.map((line) => JSON.parse(line) as Record<string, unknown>);
    return { app, timers, tick, window, lines, events };
  }

  const secret = "http://127.0.0.1:3773/?token=sk-secret#" + dir.path;
  const run = launch();
  run.app.emit("ready");
  const { win, contents } = run.window();
  run.tick(1_500);
  contents.emit("did-fail-load", {}, -102, "ERR " + dir.path, secret, true);
  contents.emit("render-process-gone", {}, { reason: "crashed", exitCode: 5 });
  win.emit("unresponsive");
  contents.url = "t3code://app/index.html";
  contents.emit("did-finish-load");
  expect(run.timers.cleared).toEqual([]);
  contents.url = secret;
  contents.emit("did-finish-load");
  expect(run.timers.cleared).toEqual(["heartbeat", "timeout"]);
  const written = run.lines.length;
  run.tick(1_000);
  win.emit("unresponsive");
  run.timers.timeout();
  expect(run.lines).toHaveLength(written);
  expect(run.events().map(({ event }) => event)).toEqual([
    "boot",
    "ready",
    "browser-window-created",
    "heartbeat",
    "did-fail-load",
    "render-process-gone",
    "unresponsive",
    "did-finish-load",
    "did-finish-load",
    "stop",
  ]);
  expect(run.events()[3]).toMatchObject({ lag: 500, windows: 1 });
  expect(run.events()[4]).toMatchObject({ code: -102, mainFrame: true, target: "server" });
  expect(run.events().slice(-3)).toMatchObject([
    { target: "t3code" },
    { target: "server" },
    { reason: "loaded" },
  ]);
  const text = run.lines.join("\n");
  for (const leak of [dir.path, "token", "sk-secret", "127.0.0.1", "ERR"])
    expect(text).not.toContain(leak);

  const idle = launch();
  for (let i = 0; i < 1_500; i++) idle.tick(1_000);
  expect(idle.lines.length).toBe(1_000);
  const quiet = launch();
  quiet.timers.timeout();
  expect(quiet.events().at(-1)).toMatchObject({ event: "stop", reason: "timeout" });
  expect(quiet.timers.cleared).toEqual(["heartbeat", "timeout"]);

  const failing = launch(true);
  expect(() => {
    failing.app.emit("ready");
    failing.window().contents.emit("did-finish-load");
    failing.tick(1_000);
  }).not.toThrow();
});

it("selects the pinned Intel Mac desktop zip on darwin-x64 and rejects Linux", async () => {
  await using dir = await NodeFSP.mkdtempDisposable(
    NodePath.join(NodeOS.tmpdir(), "t3-native-arch-"),
  );
  const runSpy = vi
    .spyOn(bundleCommands, "runBundleCommand")
    .mockRejectedValue(new Error("curl stubbed"));
  const platformSpy = vi.spyOn(HostProcess.Platform, "defaultValue").mockReturnValue("darwin");
  const archSpy = vi.spyOn(HostProcess.Architecture, "defaultValue").mockReturnValue("x64");
  try {
    await expect(
      stageNativeT3({
        stage: dir.path,
        root: dir.path,
        launcher: "/Applications/Agent-Native.app",
        cache: NodePath.join(dir.path, "cache"),
        version: "0.1.16",
      }),
    ).rejects.toThrow("curl stubbed");
    expect(runSpy).toHaveBeenCalledWith(
      "/usr/bin/curl",
      expect.arrayContaining([expect.stringContaining("/T3-Code-0.1.16-x64.zip")]),
    );
    platformSpy.mockReturnValue("linux");
    await expect(
      stageNativeT3({
        stage: dir.path,
        root: dir.path,
        launcher: "/opt/Agent-Native",
        cache: NodePath.join(dir.path, "cache"),
        version: "0.1.16",
      }),
    ).rejects.toThrow("No verified native T3 build");
  } finally {
    runSpy.mockRestore();
    platformSpy.mockRestore();
    archSpy.mockRestore();
  }
});
