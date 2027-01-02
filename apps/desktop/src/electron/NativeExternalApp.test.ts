// oxlint-disable effecttsgo/node-builtin-import -- Unit tests exercise temp directories and mocked dmg/codesign runners.
// oxlint-disable effecttsgo/global-timers -- Helper pipe tests schedule short delays between stdin chunks.
import * as storeTool from "./StoreTool.ts";
import * as hexControl from "./HexControl.ts";
import * as meetilyControl from "./MeetilyControl.ts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import {
  openWhisprOwnerScript,
  openWhisprLaunchScript,
  prepareOpenWhisprKeychains,
} from "./OpenWhisprSupport.ts";
import {
  checkOpenWhisprLibrary,
  claimOpenWhisprLibrary,
  shareOpenWhisprCache,
  openWhisprConflict,
  openWhisprCopiesScript,
  openWhisprOrdinaryData,
  openWhisprSeparate,
} from "./OpenWhisprLibrary.ts";
import * as NodeVM from "node:vm";
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeUtil from "node:util";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import {
  NATIVE_BROWSER_APP_IDS,
  NATIVE_EXTERNAL_APP_MANIFESTS,
  createNativeExternalApps,
  isNativeExternalAppId,
  supportsLocalWebExtensionLaunch,
  type NativeExternalAppId,
  type NativeExternalRunner,
} from "./NativeExternalApp.ts";

const execFileAsync = NodeUtil.promisify(NodeChildProcess.execFile);

const cleanupDirs: string[] = [];

async function makeTempDir() {
  const dir = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "native-external-app-test-"));
  cleanupDirs.push(dir);
  return dir;
}

async function createFakeBundle(
  appPath: string,
  id: NativeExternalAppId,
  version?: string,
  bundleIdOverride?: string,
) {
  const manifest = NATIVE_EXTERNAL_APP_MANIFESTS[id];
  await NodeFSP.mkdir(NodePath.join(appPath, "Contents", "MacOS"), { recursive: true });
  await NodeFSP.writeFile(
    NodePath.join(appPath, "Contents", "MacOS", manifest.executableName),
    "#!/bin/sh\n",
    { mode: 0o755 },
  );
  await NodeFSP.writeFile(
    NodePath.join(appPath, "Contents", "Info.plist"),
    `<plist version="1.0"><dict>
  <key>CFBundleIdentifier</key><string>${bundleIdOverride ?? manifest.bundleId}</string>
  <key>CFBundleShortVersionString</key><string>${version ?? manifest.version}</string>
</dict></plist>`,
  );
}

function makeRunner(
  id: NativeExternalAppId,
  overrides: Partial<NativeExternalRunner> = {},
): NativeExternalRunner {
  const manifest = NATIVE_EXTERNAL_APP_MANIFESTS[id];
  // Never let a test read or write the signed-in account's library.
  const accountHome = NodePath.join(NodeOS.tmpdir(), "native-app-home-" + NodeCrypto.randomUUID());
  cleanupDirs.push(accountHome);
  return {
    accountHome,
    execFile: async (file, args) => {
      if (file === "/usr/bin/osascript" && args[3] === openWhisprCopiesScript)
        return { stdout: "[]", stderr: "" };
      if (file === "/usr/bin/codesign" && args[0] === "-dv") {
        return {
          stdout: "",
          stderr: `Identifier=${manifest.bundleId}\nTeamIdentifier=${manifest.teamId}\n`,
        };
      }
      if (
        id === "openwhispr" &&
        file === "/usr/bin/osascript" &&
        args[4] === manifest.bundleId &&
        (args.length === 5 || (args.length === 6 && args[5]?.endsWith("/" + manifest.bundleName)))
      )
        return { stdout: "0", stderr: "" };
      if (file === "/usr/bin/ditto") {
        const dest = args[args.length - 1]!;
        await createFakeBundle(dest, id);
      }
      return { stdout: "", stderr: "" };
    },
    spawn: () => ({ pid: process.pid }),
    fetchImpl: async () => new Response("not mocked", { status: 500 }),
    systemSearchPaths: { zed: [], ghostty: [], zen: [], brave: [], openwhispr: [] },
    ...overrides,
  };
}

afterEach(async () => {
  while (cleanupDirs.length > 0) {
    await NodeFSP.rm(cleanupDirs.pop()!, { recursive: true, force: true }).catch(() => {});
  }
});

describe("NativeExternalApp manifests", () => {
  it("pins verified HTTPS Mac artifacts, checksums, signing identities and starter mods for Zed and Ghostty", () => {
    expect(isNativeExternalAppId("zed")).toBe(true);
    expect(isNativeExternalAppId("ghostty")).toBe(true);
    expect(isNativeExternalAppId("musescore")).toBe(true);
    expect(isNativeExternalAppId("helio")).toBe(true);
    expect(isNativeExternalAppId("audacity")).toBe(true);
    expect(isNativeExternalAppId("mixxx")).toBe(true);
    expect(isNativeExternalAppId("unknown")).toBe(false);

    for (const id of ["zed", "ghostty"] as const) {
      const manifest = NATIVE_EXTERNAL_APP_MANIFESTS[id];
      expect(manifest.urls.length).toBeGreaterThan(0);
      for (const url of manifest.urls) {
        expect(url.startsWith("https://")).toBe(true);
      }
      expect(manifest.sha256).toMatch(/^[0-9a-f]{64}$/);
      expect(manifest.teamId).toMatch(/^[A-Z0-9]{10}$/);
      expect(manifest.bundleId).toBeTruthy();
      expect(manifest.license).toBeTruthy();
      expect(manifest.sourceUrl.startsWith("https://github.com/")).toBe(true);
      expect(manifest.mods.length).toBeGreaterThanOrEqual(2);
    }
  });
});

describe("createNativeExternalApps", () => {
  it("keeps Handy on its signed managed copy and refuses a handoff to another profile", async () => {
    const root = await makeTempDir();
    const app = NodePath.join(root, "handy", "Handy.app");
    const system = NodePath.join(root, "system", "Handy.app");
    using _tool = vi.spyOn(storeTool, "storeToolPath").mockResolvedValue("tool");
    let owner = "running";
    const base = makeRunner("handy");
    const fetchImpl = vi.fn(base.fetchImpl);
    const spawn = vi.fn(base.spawn);
    const apps = createNativeExternalApps(root, true, {
      ...base,
      spawn,
      fetchImpl,
      systemSearchPaths: { handy: [system] },
      execFile: async (file, args) =>
        file === "tool" ? { stdout: owner, stderr: "" } : base.execFile(file, args),
    });
    await createFakeBundle(system, "handy");
    expect((await apps.status("handy")).installed).toBe(false);
    owner = "personal";
    await expect(apps.install("handy")).rejects.toThrow(/already installed outside/);
    expect(fetchImpl).not.toHaveBeenCalled();
    await createFakeBundle(app, "handy", "0.10.4-beta");
    expect((await apps.status("handy")).installed).toBe(false);
    owner = "idle";
    await expect(apps.install("handy")).rejects.toThrow(/Handy has changed/);
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(await NodeFSP.readFile(NodePath.join(app, "Contents/Info.plist"), "utf8")).toContain(
      "0.10.4",
    );
    owner = "personal";
    await createFakeBundle(app, "handy");
    expect((await apps.status("handy")).source).toBe("managed");
    await expect(apps.install("handy")).rejects.toThrow(/already installed outside/);
    await expect(apps.launch("handy")).rejects.toThrow(/already installed outside/);
    for (owner of ["running", process.pid + ":1798000000.000001"]) {
      await expect(apps.launch("handy")).rejects.toThrow(/Quit Handy first/);
      await expect(apps.install("handy")).rejects.toThrow(/Quit Handy first/);
      await expect(apps.remove("handy")).rejects.toThrow(/Quit Handy first/);
      await expect(apps.setMod("handy", "spoken-formatting", true)).rejects.toThrow(
        /Quit Handy first/,
      );
    }
    owner = "";
    await expect(apps.launch("handy")).rejects.toThrow(/verify the Handy process/);
    owner = "idle";
    expect(spawn).not.toHaveBeenCalled();
    await apps.setMod("handy", "spoken-formatting", true);
    await apps.setMod("handy", "voice-snippets", true);
    expect((await apps.status("handy")).enabledMods).toEqual([
      "spoken-formatting",
      "voice-snippets",
    ]);
    await apps.setMod("handy", "spoken-formatting", false);
    expect((await apps.status("handy")).enabledMods).toEqual(["voice-snippets"]);
    const data = NodePath.join(base.accountHome!, "Library/Application Support/com.pais.handy");
    await NodeFSP.mkdir(data, { recursive: true });
    // Handy was opened here once, which claims the account library.
    await NodeFSP.writeFile(NodePath.join(root, "handy", "handy-library"), "0.10.3");
    const phrases = [{ phrase: "my sample address", value: "42 Example Street" }];
    const turnOn = { snippets: phrases, on: true };
    expect(await apps.handyLiveSnippets(turnOn)).toEqual({ state: "on", snippets: phrases });
    expect(await apps.handyLiveSnippets()).toEqual({ state: "on", snippets: phrases });
    const off = { state: "off", snippets: phrases };
    const idle = owner;
    owner = "running";
    expect(await apps.handyLiveSnippets({ on: false })).toEqual({
      state: "on",
      problem: "running",
      snippets: phrases,
    });
    await expect(apps.setMod("handy", "voice-snippets", false)).rejects.toThrow(/Quit Handy first/);
    owner = idle;
    expect(await apps.handyLiveSnippets({ on: false })).toEqual(off);
    await apps.handyLiveSnippets(turnOn);
    await apps.setMod("handy", "voice-snippets", false);
    expect(await apps.handyLiveSnippets()).toEqual(off);
    await expect(apps.handyLiveSnippets(turnOn)).rejects.toThrow(/Add Voice snippets/);
    await NodeFSP.rm(data, { recursive: true });
    await apps.setMod("handy", "voice-snippets", true);
    await apps.setMod("handy", "voice-snippets", false);
    expect((await apps.status("handy")).enabledMods).toEqual([]);
    // A damaged list is kept aside, and turning off still works.
    const base_ = NodePath.join(root, "handy");
    const stored = NodePath.join(base_, "snippets.json");
    await NodeFSP.writeFile(stored, "[{");
    expect(await apps.handyLiveSnippets({ on: false })).toEqual({
      state: "off",
      problem: "damaged",
      snippets: [],
    });
    const aside = (await NodeFSP.readdir(base_)).find((n) => n.startsWith("snippets.damaged-"))!;
    expect(await NodeFSP.readFile(NodePath.join(base_, aside), "utf8")).toBe("[{");
    // An unreadable one is never written over.
    await NodeFSP.mkdir(stored);
    expect(await apps.handyLiveSnippets({ on: false })).toEqual({
      state: "off",
      problem: "unread",
      snippets: null,
    });
    await expect(apps.handyLiveSnippets({ snippets: phrases })).rejects.toThrow(/Could not read/);
    await NodeFSP.rmdir(stored);
    await apps.handyLiveSnippets({ snippets: phrases });
    // The list survives the app, so a reinstall finds it again.
    await apps.remove("handy");
    expect((await apps.handyLiveSnippets()).snippets).toEqual(phrases);
  });

  it("refuses unclaimed Handy data and preserves its own library across reinstall", async () => {
    using _tool = vi.spyOn(storeTool, "storeToolPath").mockResolvedValue("tool");
    const root = await makeTempDir();
    const payload = "Handy installer";
    const fetchImpl = vi.fn(async () => new Response(payload));
    const runner = makeRunner("handy", { fetchImpl });
    const manifest = NATIVE_EXTERNAL_APP_MANIFESTS.handy;
    let removes = 0;
    let owner = "idle";
    const apps = createNativeExternalApps(
      root,
      true,
      {
        ...runner,
        execFile: async (file, args) => {
          if (file === "/bin/ps")
            return {
              stdout: owner === "idle" ? "" : "S " + NodePath.join(app, "Contents/MacOS/handy"),
              stderr: "",
            };
          if (file !== "tool") return runner.execFile(file, args);
          if (args[0] === "--handy-remove" && ++removes === 2)
            return { stdout: "running", stderr: "" };
          if (args[0] === "--handy-open") owner = process.pid + ":1798000000.123456";
          return { stdout: owner, stderr: "" };
        },
      },
      {
        ...NATIVE_EXTERNAL_APP_MANIFESTS,
        handy: {
          ...manifest,
          maxDownloadBytes: payload.length,
          sha256: NodeCrypto.createHash("sha256").update(payload).digest("hex"),
        },
      },
    );
    const app = NodePath.join(root, "handy", manifest.bundleName);
    const data = NodePath.join(
      runner.accountHome!,
      "Library",
      "Application Support",
      "com.pais.handy",
    );
    const history = NodePath.join(data, "history.db");
    await NodeFSP.mkdir(data, { recursive: true });
    await NodeFSP.writeFile(history, "original");
    await expect(apps.install("handy")).rejects.toThrow(/separate Handy library/);
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(await NodeFSP.readFile(history, "utf8")).toBe("original");
    await NodeFSP.rename(data, data + ".prior");
    await NodeFSP.mkdir(data);
    await NodeFSP.writeFile(NodePath.join(data, ".DS_Store"), "metadata");
    const receipt = NodePath.join(root, "handy", "handy-library");
    await NodeFSP.mkdir(NodePath.dirname(receipt), { recursive: true });
    await NodeFSP.writeFile(receipt, "");
    await createFakeBundle(app, "handy", "0.10.2");
    expect(await apps.launch("handy")).toMatchObject({ version: "0.10.3", running: true });
    const started = owner;
    owner = started + ":accessibility";
    expect((await apps.status("handy")).handyNeedsAccessibility).toBe(true);
    owner = started;
    expect((await apps.status("handy")).handyNeedsAccessibility).toBeUndefined();
    owner = "idle";
    expect((await apps.status("handy")).version).toBe("0.10.3");
    expect(await NodeFSP.readFile(receipt, "utf8")).toBe("0.10.3");
    expect(fetchImpl).toHaveBeenCalledOnce();
    await NodeFSP.writeFile(history, "kept");
    await expect(apps.remove("handy")).rejects.toThrow(/Quit Handy first/);
    expect(NodeFS.existsSync(app)).toBe(true);
    expect((await apps.remove("handy")).installed).toBe(false);
    expect((await apps.install("handy")).installed).toBe(true);
    expect(await NodeFSP.readFile(history, "utf8")).toBe("kept");
    await NodeFSP.rename(data, data + ".kept");
    await NodeFSP.rename(data + ".prior", data);
    const privateFolder = NodePath.join(apps.profileDir("handy"), "home");
    await NodeFSP.mkdir(privateFolder, { recursive: true });
    await NodeFSP.writeFile(NodePath.join(privateFolder, "older"), "untouched");
    expect((await apps.install("handy")).installed).toBe(true);
    expect(await NodeFSP.readFile(history, "utf8")).toBe("original");
    expect(await NodeFSP.readFile(NodePath.join(privateFolder, "older"), "utf8")).toBe("untouched");
    expect(await apps.status("handy")).toMatchObject({ earlierLibrary: true });
    await apps.remove("handy");
    await NodeFSP.rename(data, data + ".backup");
    expect((await apps.install("handy")).installed).toBe(true);
    await createFakeBundle(app, "handy", "0.10.4");
    const calls = fetchImpl.mock.calls.length;
    expect((await apps.install("handy")).version).toBe("0.10.4");
    expect(fetchImpl).toHaveBeenCalledTimes(calls);
    await apps.remove("handy");
    expect(await NodeFSP.readFile(receipt, "utf8")).toBe("0.10.4");
    await expect(apps.install("handy")).rejects.toThrow(/newer Handy used/);
    expect(fetchImpl).toHaveBeenCalledTimes(calls);
  });

  it("never replaces a Handy update that arrived during Get", async () => {
    using _tool = vi.spyOn(storeTool, "storeToolPath").mockResolvedValue("tool");
    const root = await makeTempDir();
    const manifest = NATIVE_EXTERNAL_APP_MANIFESTS.handy;
    const app = NodePath.join(root, "handy", manifest.bundleName);
    const payload = "synthetic";
    await createFakeBundle(app, "handy", "0.10.2");
    const runner = makeRunner("handy", {
      fetchImpl: async () => {
        await createFakeBundle(app, "handy", "0.10.5");
        return new Response(payload);
      },
    });
    const apps = createNativeExternalApps(
      root,
      true,
      {
        ...runner,
        execFile: async (file, args) =>
          file === "tool" ? { stdout: "idle", stderr: "" } : runner.execFile(file, args),
      },
      {
        ...NATIVE_EXTERNAL_APP_MANIFESTS,
        handy: {
          ...manifest,
          maxDownloadBytes: payload.length,
          sha256: NodeCrypto.createHash("sha256").update(payload).digest("hex"),
        },
      },
    );
    await expect(apps.install("handy")).rejects.toThrow(/Handy has changed/);
    expect((await apps.status("handy")).version).toBe("0.10.5");
  });

  it.each(["home", "models", "tmp"])(
    "protects old Handy %s data on Get, Open and removal",
    async (folder) => {
      using _tool = vi.spyOn(storeTool, "storeToolPath").mockResolvedValue("tool");
      const root = await makeTempDir();
      const runner = makeRunner("handy");
      const fetchImpl = vi.fn(runner.fetchImpl);
      const apps = createNativeExternalApps(root, true, {
        ...runner,
        fetchImpl,
        execFile: async (file, args) =>
          file === "tool" ? { stdout: "idle", stderr: "" } : runner.execFile(file, args),
      });
      const old = NodePath.join(apps.profileDir("handy"), folder);
      await NodeFSP.mkdir(old, { recursive: true });
      const data = NodePath.join(old, "saved");
      await NodeFSP.writeFile(data, "private");
      await expect(apps.install("handy")).rejects.toThrow(/move native-apps\/handy\/profile/);
      expect(fetchImpl).not.toHaveBeenCalled();
      await createFakeBundle(NodePath.join(root, "handy", "Handy.app"), "handy");
      expect((await apps.status("handy")).earlierLibrary).not.toBe(true);
      await expect(apps.launch("handy")).rejects.toThrow(/move native-apps\/handy\/profile/);
      await apps.remove("handy");
      expect(await NodeFSP.readFile(data, "utf8")).toBe("private");
    },
  );

  it("binds Handy to the exact Launch Services result and rejects PID reuse", async () => {
    using _tool = vi.spyOn(storeTool, "storeToolPath").mockResolvedValue("tool");
    const root = await makeTempDir();
    const app = NodePath.join(root, "handy", "Handy.app");
    await createFakeBundle(app, "handy");
    const runner = makeRunner("handy");
    const requests: string[][] = [];
    const raised: string[][] = [];
    let current = "idle";
    let windows = "0";
    const key = process.pid + ":1798000000.123456";
    const apps = createNativeExternalApps(root, true, {
      ...runner,
      execFile: async (file, args) => {
        if (file === "/bin/ps")
          return { stdout: "S " + NodePath.join(app, "Contents/MacOS/handy"), stderr: "" };
        if (file === "/usr/bin/osascript") {
          raised.push(args.slice(4));
          const stdout = windows;
          windows = "1";
          return { stdout, stderr: "" };
        }
        if (file !== "tool") return runner.execFile(file, args);
        if (args[0] === "--handy-open") {
          requests.push([...args]);
          current = key;
        }
        return { stdout: current, stderr: "" };
      },
    });
    for (const folder of ["home", "models", "tmp"]) {
      await NodeFSP.mkdir(NodePath.join(apps.profileDir("handy"), folder), { recursive: true });
    }
    await apps.bringToFront("handy", () => true);
    expect((await apps.launch("handy")).running).toBe(true);
    expect(raised).toEqual([]);
    // The process answers before its window is up, so the raise tries again.
    await apps.bringToFront("handy", () => true);
    const target = [String(process.pid), NodePath.join(app, "Contents/MacOS/handy")];
    expect(raised).toEqual([target, target]);
    await apps.bringToFront("handy", () => false);
    expect(raised).toHaveLength(2);
    await apps.launch("handy");
    expect(requests).toEqual([["--handy-open", app, "HANDY_DISABLE_UPDATER=1"]]);
    current = process.pid + ":1798000000.123457";
    raised.length = 0;
    await apps.bringToFront("handy", () => true);
    expect(raised).toEqual([]);
    expect((await apps.status("handy")).running).toBe(false);
    await expect(apps.launch("handy")).rejects.toThrow(/Quit Handy first/);
    expect(requests).toHaveLength(1);
    current = "idle";
    expect((await apps.launch("handy")).running).toBe(true);
    expect(requests).toHaveLength(2);
    current = "idle";
    await apps.remove("handy");
    expect((await apps.status("handy")).installed).toBe(false);
  });

  it("refuses another Hex after Get and reuses only the recorded Store process", async () => {
    const root = await makeTempDir();
    const managed = NodePath.join(root, "hex", "Hex.app");
    const executable = NodePath.join(managed, "Contents", "MacOS", "hex");
    const runner = makeRunner("hex");
    const spawn = vi.fn(runner.spawn);
    const activations: string[][] = [];
    const probes: string[] = [];
    let birth = "1798000000.123456";
    let owner = process.pid;
    const run = vi.fn(async (args: string[]) =>
      args[0] === "status" ? { pid: owner, app_version: "3.9.1" } : {},
    );
    using _hex = vi.spyOn(hexControl, "hexCommand").mockResolvedValue(run);
    let count = "1";
    const apps = createNativeExternalApps(
      root,
      true,
      {
        ...runner,
        spawn,
        storeToolPath: async () => "tool",
        execFile: async (file, args) => {
          if (file === "tool" && (args[0] === "--hex-start" || args[0] === "--hex-status")) {
            probes.push(args[0]);
            return { stdout: birth, stderr: "" };
          }
          if (file === "/bin/ps") return { stdout: "S " + executable + " app", stderr: "" };
          if (file !== "/usr/bin/osascript") return runner.execFile(file, args);
          if (args.length === 5 && args.at(-1) === "anomaly.hex")
            return { stdout: count, stderr: "" };
          activations.push(args.slice(4));
          return { stdout: "1", stderr: "" };
        },
      },
      {
        ...NATIVE_EXTERNAL_APP_MANIFESTS,
        hex: { ...NATIVE_EXTERNAL_APP_MANIFESTS.hex, minDarwinMajor: 0 },
      },
    );
    await createFakeBundle(managed, "hex");
    expect(await apps.install("hex")).toMatchObject({ source: "managed", running: false });
    await expect(apps.launch("hex")).rejects.toThrow(/other copy of Hex/);
    count = "";
    await expect(apps.launch("hex")).rejects.toThrow();
    expect(spawn).not.toHaveBeenCalled();
    expect(activations).toEqual([]);
    expect(await apps.runningPid("hex")).toBeUndefined();

    count = "0\n";
    await Promise.all([apps.launch("hex"), apps.launch("hex")]);
    expect(spawn).toHaveBeenCalledExactlyOnceWith(
      executable,
      ["app"],
      expect.objectContaining({ HOME: apps.profileDir("hex") }),
    );
    expect(activations).toEqual([[String(process.pid), executable]]);
    expect(run).toHaveBeenCalledWith(["window", "show"]);
    probes.length = 0;
    expect((await apps.status("hex")).running).toBe(true);
    expect(probes).toEqual(["--hex-status"]);
    owner++;
    run.mockClear();
    await expect(apps.launch("hex")).rejects.toThrow(/quit it and try again/i);
    expect(run).not.toHaveBeenCalledWith(["window", "show"]);
    owner = process.pid;
    birth = "1798000000.123457";
    count = "1";
    await expect(apps.launch("hex")).rejects.toThrow(/other copy/);
    expect(run).not.toHaveBeenCalledWith(["window", "show"]);
  });

  it("confines Hex actions and selection to the exact running Store copy", async () => {
    const root = await makeTempDir();
    const managed = NodePath.join(root, "hex", "Hex.app");
    const executable = NodePath.join(managed, "Contents", "MacOS", "hex");
    await createFakeBundle(managed, "hex");
    let command = executable + " app";
    const runner = makeRunner("hex");
    const apps = createNativeExternalApps(
      root,
      true,
      {
        ...runner,
        execFile: (file, args) =>
          file === "/bin/ps"
            ? Promise.resolve({ stdout: "S " + command, stderr: "" })
            : runner.execFile(file, args),
      },
      {
        ...NATIVE_EXTERNAL_APP_MANIFESTS,
        hex: { ...NATIVE_EXTERNAL_APP_MANIFESTS.hex, minDarwinMajor: 0 },
      },
    );
    const profile = apps.profileDir("hex");
    const runtime = NodePath.join(root, "hex", "runtime");
    await NodeFSP.mkdir(NodePath.join(profile, "support"), { recursive: true });
    await NodeFSP.mkdir(runtime, { recursive: true });
    const marker = NodePath.join(runtime, "launched.json");
    const record = { pid: process.pid, appPath: managed, source: "managed" };
    const run = vi.fn(async (args: string[]) => {
      if (args[0] === "status") return { pid: process.pid, app_version: "3.9.1" };
      return { settings: [{ key: "sound_effects", value: true }] };
    });
    const prepare = vi.spyOn(hexControl, "hexCommand").mockResolvedValue(run);
    const verify = vi.fn(async () => false);
    const selection = vi.fn(async () => "Synthetic");
    try {
      expect(await apps.hexSelection(selection)).toBeNull();
      expect(await apps.setHexSounds(false, verify)).toBe(false);
      await NodeFSP.writeFile(marker, JSON.stringify(record));
      command = "/Applications/Hex.app/Contents/MacOS/hex app";
      expect(await apps.setHexSounds(false, verify)).toBe(false);
      expect(await apps.hexSelection(selection)).toBeNull();
      expect(prepare).not.toHaveBeenCalled();
      command = executable + " app";
      expect(await apps.hexSelection(selection)).toEqual({ text: "Synthetic", pid: process.pid });
      expect(prepare).toHaveBeenCalledWith(managed, profile);
      expect(selection).toHaveBeenCalledExactlyOnceWith(process.pid, managed);
      expect(await apps.setHexSounds(false, verify)).toBe(false);
      expect(verify).toHaveBeenCalledOnce();
      expect(run.mock.calls.some(([args]) => args[1] === "set")).toBe(false);
      expect(
        await apps.hexSelection(async () => {
          await NodeFSP.unlink(marker);
          return "Stale";
        }),
      ).toBeNull();
      expect(await apps.setHexSounds(false, verify)).toBe(false);
      expect(verify).toHaveBeenCalledOnce();
    } finally {
      prepare.mockRestore();
    }
  });

  it("does not replace a model or continue after a download refusal", async () => {
    const root = await makeTempDir();
    const { prepareMeetilyModels } =
      await import("../../../../agent-native/upstream/packages/mods/desktop/MeetilySupport.ts");
    const verifyMeetilyModels = async (path: string, download: typeof fetch) =>
      (await prepareMeetilyModels(path)).provision(download);
    const profile = NodePath.join(root, "profile");
    await NodeFSP.mkdir(profile, { mode: 0o700 });
    const refuse = vi.fn(async () => new Response("no", { status: 403 }));
    await expect(verifyMeetilyModels(profile, refuse)).rejects.toThrow("403");
    expect(refuse).toHaveBeenCalledOnce();
    expect(refuse).toHaveBeenCalledWith(
      "https://huggingface.co/buckets/zackriya/parakeet-tdt-0.6b-v3-onnx-bucket/resolve/encoder-model.int8.onnx",
      expect.objectContaining({ credentials: "omit", referrerPolicy: "no-referrer" }),
    );
    const dir = NodePath.join(
      profile,
      "Library/Application Support/com.meetily.ai/models/parakeet/parakeet-tdt-0.6b-v3-int8",
    );
    const redirect = vi.fn(async () => Response.redirect("https://unexpected.invalid/model"));
    await expect(verifyMeetilyModels(profile, redirect)).rejects.toThrow("destination");
    expect(redirect).toHaveBeenCalledOnce();
    const broken = vi.fn(async () => new Response("truncated"));
    await expect(verifyMeetilyModels(profile, broken)).rejects.toThrow("verification failed");
    expect(await NodeFSP.readdir(dir)).toEqual([]);
    const saved = NodePath.join(root, "original");
    await NodeFSP.writeFile(saved, "user content");
    const file = NodePath.join(dir, "encoder-model.int8.onnx");
    await NodeFSP.symlink(saved, file);
    await expect(verifyMeetilyModels(profile, broken)).rejects.toThrow("path changed");
    expect(broken).toHaveBeenCalledOnce();
    expect(await NodeFSP.readFile(saved, "utf8")).toBe("user content");
  });

  it("keeps Meetily managed, protects saved copies and refuses an unprepared launch", async () => {
    const root = await makeTempDir();
    const manifest = NATIVE_EXTERNAL_APP_MANIFESTS.meetily;
    expect(manifest.systemAppNames).toEqual([]);
    expect(manifest.verifyGatekeeper).toBe(true);
    expect(manifest.teamId).toBe("554AZZ38TB");
    expect(manifest.normalizeVersion?.("0.5.2")).toBeNull();
    expect(manifest.mods.map((mod) => mod.id)).toEqual(["correct-transcript", "label-speakers"]);
    const bundle = NodePath.join(root, "meetily", manifest.bundleName);
    await createFakeBundle(bundle, "meetily");
    const spawn = vi.fn(() => ({ pid: process.pid }));
    const start = vi.fn(async () => {});
    const apps = createNativeExternalApps(
      root,
      true,
      makeRunner("meetily", {
        spawn,
        createStoreTool: () => ({ prepare: async () => "stub", start, stop: vi.fn() }),
      }),
    );
    const installed = await apps.install("meetily");
    expect(installed.verified).toBe(true);
    const { env, sandboxProfile } = manifest.buildLaunch(installed.profileDir, {
      HOME: "/personal",
    });
    expect(env.HOME).toBe(installed.profileDir);
    expect(env.CFFIXED_USER_HOME).toBe(installed.profileDir);
    expect(sandboxProfile).toContain("(deny network-outbound");
    expect(sandboxProfile).not.toContain("/personal");
    expect(sandboxProfile).toContain("(deny user-preference*)");
    expect(sandboxProfile).not.toContain('(subpath "/Library/Apple');
    for (const name of ["MobileDevice", "DeviceInterface"]) {
      expect(sandboxProfile).toContain(
        `(literal "/Library/Apple/System/Library/PrivateFrameworks/${name}.framework/Versions/A/${name}")`,
      );
    }
    const { MeetilyModelsRequired } = await import("./NativeExternalApp.ts");
    await expect(apps.launch("meetily")).rejects.toBeInstanceOf(MeetilyModelsRequired);
    await expect(apps.meeting({ action: "inspect" })).rejects.toThrow("verified Meetily");
    await expect(apps.setMod("meetily", "unknown", true)).rejects.toThrow("Unknown");
    const file = NodePath.join(installed.profileDir, "Documents", "notes.txt");
    await NodeFSP.writeFile(file, "private fixture", { flag: "wx" });
    for (const order of [manifest.mods, [...manifest.mods].reverse()]) {
      for (const tool of order) await apps.setMod("meetily", tool.id, true);
      const again = await apps.setMod("meetily", order[0]!.id, true);
      expect(again.enabledMods).toHaveLength(2);
      const one = await apps.setMod("meetily", order[0]!.id, false);
      expect(one.enabledMods).toEqual([order[1]!.id]);
      await apps.setMod("meetily", order[1]!.id, false);
      expect((await apps.status("meetily")).enabledMods).toEqual([]);
    }
    expect(start).not.toHaveBeenCalled();
    expect(spawn).not.toHaveBeenCalled();
    await apps.remove("meetily");
    expect(await NodeFSP.readFile(file, "utf8")).toBe("private fixture");
  });

  it.each(["meetily", "openwhispr", "handy", "anarlog"] as const)(
    "reopens only the recorded %s process and requires a visible window",
    async (id) => {
      using _tool = vi.spyOn(storeTool, "storeToolPath").mockResolvedValue("tool");
      const root = NodePath.join(await makeTempDir(), "linked-home");
      await NodeFSP.symlink(await makeTempDir(), root);
      const manifest = NATIVE_EXTERNAL_APP_MANIFESTS[id];
      const managed = NodePath.join(root, id, manifest.bundleName);
      const executable = NodePath.join(managed, "Contents/MacOS", manifest.executableName);
      await createFakeBundle(managed, id);
      const runtime = NodePath.join(root, id, "runtime");
      await NodeFSP.mkdir(runtime);
      const marker = NodePath.join(runtime, "launched.json");
      const record = {
        pid: process.pid,
        appPath: managed,
        source: "managed",
        started: "123456789.123456",
      };
      await NodeFSP.writeFile(marker, JSON.stringify(record));
      const data = NodePath.join(root, id, "profile", "data");
      let command = executable;
      if (id === "openwhispr") command += " --user-data-dir=" + data;
      if (id === "anarlog") command += " --profile " + NodePath.dirname(data);
      let started = record.started;
      let visible = true;
      let minimized = false;
      let trusted = true;
      let elsewhere = false;
      let display = true;
      let replaced = false;
      let onDelay = () => {};
      let onSend = () => {};
      const target = { descriptorType: 0x6b706964 };
      const address = vi.fn(() => target);
      let refusal = 0;
      const nil = { isNil: (): boolean => true };
      let sendError: { isNil: () => boolean; code?: string } = nil;
      const send = vi.fn(() => {
        if (!refusal) onSend();
        return {
          isNil: (): boolean => false,
          paramDescriptorForKeyword: (keyword: number) =>
            keyword === 0x6572726e && refusal
              ? { isNil: (): boolean => false, int32Value: refusal }
              : nil,
        };
      });
      const event = vi.fn(() => ({ sendEventWithOptionsTimeoutError: send }));
      const url = (path: string) => ({
        path,
        URLByResolvingSymlinksInPath: { path: NodeFS.realpathSync(path) },
      });
      const guest = {
        isNil: () => false,
        isHidden: false,
        get unhide() {
          this.isHidden = false;
          visible = true;
          return true;
        },
        isFinishedLaunching: true,
        executableURL: url(await NodeFSP.realpath(executable)),
        bundleURL: url(await NodeFSP.realpath(managed)),
        bundleIdentifier: manifest.bundleId,
        activateWithOptions: vi.fn(() => true),
        isEqual: (other: unknown): boolean => other === guest,
      };
      const window = {
        kCGWindowOwnerPID: process.pid,
        kCGWindowLayer: 0,
        kCGWindowAlpha: 1,
        kCGWindowIsOnscreen: true,
        kCGWindowBounds: { X: 0, Y: 0, Width: 960, Height: 640 },
      };
      const identity = (value: unknown) => value;
      const runner = makeRunner(id);
      const spawn = vi.fn(runner.spawn);
      const execFile = vi.fn<NativeExternalRunner["execFile"]>(async (file, args) => {
        if (file === "tool")
          return { stdout: id === "handy" ? process.pid + ":" + started : started, stderr: "" };
        if (file === "/bin/ps") {
          const stdout = args.includes("lstart=")
            ? started
            : args.includes("command=")
              ? command
              : "S " + command;
          return { stdout, stderr: "" };
        }
        if (file !== "/usr/bin/osascript") return runner.execFile(file, args);
        if (id === "openwhispr" && args.length === 5 && args[4] === manifest.bundleId)
          return { stdout: String(process.pid), stderr: "" };
        // Exercise the actual JXA branches with AppKit and the window list stubbed.
        expect(args.slice(4)).toEqual([
          String(process.pid),
          executable,
          managed,
          manifest.bundleId,
        ]);
        const stdout: string = NodeVM.runInNewContext(args[3] + "\nrun(argv)", {
          argv: args.slice(4),
          Ref: () => [],

          ObjC: {
            import: identity,
            unwrap: identity,
            castRefToObject: identity,
            deepUnwrap: identity,
          },
          $: Object.assign((value?: unknown) => value ?? sendError, {
            kCGWindowListOptionOnScreenOnly: 1,
            kCGWindowListOptionAll: 0,
            NSScreen: {
              screens: {
                count: display ? "1" : "0",
                objectAtIndex: () => ({
                  frame: { origin: { x: 0, y: 0 }, size: { width: 1512, height: 982 } },
                }),
              },
            },
            NSDate: { dateWithTimeIntervalSinceNow: identity },
            NSRunLoop: { currentRunLoop: { runUntilDate: () => onDelay() } },
            NSAppleEventSendWaitForReply: 3,
            NSAppleEventSendCanInteract: 0x20,
            AXIsProcessTrusted: () => trusted,
            AXUIElementSetMessagingTimeout: identity,
            AXUIElementCreateApplication: identity,
            AXUIElementCopyAttributeValue: (_: unknown, key: string, result: unknown[]) => {
              result.push(
                key === "AXWindows"
                  ? { count: minimized || elsewhere ? "1" : "0", objectAtIndex: () => window }
                  : key === "AXSubrole"
                    ? "AXStandardWindow"
                    : minimized,
              );
              return 0;
            },
            AXUIElementSetAttributeValue: () => {
              minimized = false;
              return 0;
            },
            AXUIElementPerformAction: () => {
              visible = !minimized && !elsewhere;
              return 0;
            },
            NSURL: { fileURLWithPath: url },
            NSApplicationActivateAllWindows: 1,
            NSApplicationActivateIgnoringOtherApps: 2,
            NSRunningApplication: {
              runningApplicationWithProcessIdentifier: (pid: number) =>
                pid === process.pid && !replaced ? guest : nil,
            },
            NSAppleEventDescriptor: {
              descriptorWithProcessIdentifier: address,
              appleEventWithEventClassEventIDTargetDescriptorReturnIDTransactionID: event,
            },
            CGWindowListCopyWindowInfo: (options: number) => [
              { ...window, kCGWindowOwnerPID: process.pid + 1 },
              { ...window, kCGWindowLayer: 3 },
              { ...window, kCGWindowAlpha: 0 },
              { ...window, kCGWindowBounds: { ...window.kCGWindowBounds, Width: 1 } },
              ...(visible ? [window] : []),
              ...(options === 0
                ? [
                    {
                      ...window,
                      kCGWindowIsOnscreen: false,
                      kCGWindowBounds: { X: 0, Y: 0, Width: 1728, Height: 33 },
                    },
                    {
                      ...window,
                      kCGWindowIsOnscreen: false,
                      kCGWindowBounds: { X: 0, Y: 0, Width: 64, Height: 64 },
                    },
                  ]
                : []),
            ],
          }),
        });
        return { stdout, stderr: "" };
      });
      const apps = createNativeExternalApps(
        root,
        true,
        { ...runner, spawn, execFile },
        { ...NATIVE_EXTERNAL_APP_MANIFESTS, [id]: { ...manifest, minDarwinMajor: 0 } },
      );
      const stamp = vi
        .spyOn(meetilyControl, "meetingStart")
        .mockImplementation(async () => started);
      try {
        expect((await apps.launch(id)).running).toBe(true);
        expect(guest.activateWithOptions).toHaveBeenCalledExactlyOnceWith(3);
        expect(send).not.toHaveBeenCalled();

        visible = false;
        display = false;
        await expect(apps.launch(id)).rejects.toThrow(/Connect a display/);
        display = true;
        guest.isHidden = true;
        expect((await apps.launch(id)).running).toBe(true);
        expect(guest.isHidden).toBe(false);
        visible = false;
        elsewhere = true;
        await expect(apps.launch(id)).rejects.toThrow(/switch to its Space/);
        onDelay = () => {
          started = "123456790.234567";
        };
        await expect(apps.launch(id)).rejects.toThrow(/closed or changed/);
        started = record.started;
        onDelay = () => {};
        expect(send).not.toHaveBeenCalled();
        elsewhere = false;
        minimized = true;
        guest.activateWithOptions.mockClear();
        expect((await apps.launch(id)).running).toBe(true);
        expect(guest.activateWithOptions).toHaveBeenCalledTimes(3);
        expect(minimized).toBe(false);
        expect(send).not.toHaveBeenCalled();

        // A Space switch can finish after activation without needing a new window.
        visible = false;
        onDelay = () => {
          visible = true;
        };
        expect((await apps.launch(id)).running).toBe(true);
        expect(send).not.toHaveBeenCalled();

        visible = false;
        onDelay = () => {};
        onSend = () => {
          onDelay = () => {
            visible = true;
          };
        };
        expect((await apps.launch(id)).running).toBe(true);
        expect(address).toHaveBeenCalledExactlyOnceWith(process.pid);
        expect(event).toHaveBeenCalledExactlyOnceWith(0x61657674, 0x72617070, target, -1, 0);
        expect(send).toHaveBeenCalledExactlyOnceWith(0x23, 60, nil);
        expect(guest.activateWithOptions.mock.invocationCallOrder.at(-1)).toBeGreaterThan(
          send.mock.invocationCallOrder[0]!,
        );

        visible = false;
        onDelay = () => {};
        onSend = () => {};
        await expect(apps.launch(id)).rejects.toThrow(/could not show/i);
        expect(send).toHaveBeenCalledTimes(2);

        onDelay = () => {
          replaced = true;
        };
        // JXA throws during the identity check. Node includes the full command in
        // this error, so expose only the app name even when the command fails.
        await expect(apps.launch(id)).rejects.toThrow(
          new Error(
            `Could not show the running ${manifest.name} window. Open ${manifest.name} from the menu bar, or quit it and try again.`,
          ),
        );
        expect(send).toHaveBeenCalledTimes(2);

        replaced = false;
        onDelay = () => {
          throw new Error("Command failed: /usr/bin/osascript " + executable);
        };
        await expect(apps.launch(id)).rejects.toThrow(
          new Error(
            `Could not show the running ${manifest.name} window. Open ${manifest.name} from the menu bar, or quit it and try again.`,
          ),
        );
        onDelay = () => {};
        guest.isFinishedLaunching = false;
        await expect(apps.launch(id)).rejects.toThrow(/still starting/);
        expect(send).toHaveBeenCalledTimes(2);
        onDelay = () => {
          guest.isFinishedLaunching = true;
          visible = true;
        };
        expect((await apps.launch(id)).running).toBe(true);
        expect(send).toHaveBeenCalledTimes(2);
        visible = false;
        onDelay = () => {};
        trusted = false;
        for (const status of [-1743, -1744]) {
          refusal = status;
          await expect(apps.launch(id)).rejects.toThrow(
            /macOS refused.*Automation.*quit it and try again/,
          );
        }
        refusal = 0;
        const emptyReply = { ...nil, paramDescriptorForKeyword: () => nil };
        sendError = { isNil: () => false, code: "-1712" };
        send.mockReturnValueOnce(emptyReply);
        await expect(apps.launch(id)).rejects.toThrow(
          /macOS may be asking for permission.*Show again/,
        );
        sendError = nil;
        send.mockReturnValueOnce(emptyReply);
        await expect(apps.launch(id)).rejects.toThrow(/Could not show/);
        onSend = () => {
          visible = true;
          started = "123456790.234567";
        };
        await expect(apps.launch(id)).rejects.toThrow(/closed or changed/i);
        expect(send).toHaveBeenCalledTimes(7);
        expect(spawn).not.toHaveBeenCalled();
        expect(execFile.mock.calls.some(([file]) => file === "/usr/bin/open")).toBe(false);
        expect(JSON.parse(await NodeFSP.readFile(marker, "utf8"))).toEqual(record);
      } finally {
        stamp.mockRestore();
      }
    },
  );

  it("keeps Hex controls and CLI discovery separate from any personal install", async () => {
    const root = await makeTempDir();
    const profile = NodePath.join(root, "hex", "profile");
    const manifest = NATIVE_EXTERNAL_APP_MANIFESTS.hex;
    const launch = manifest.buildLaunch(profile, {
      HOME: root,
      HEX_APPLICATION_SUPPORT_DIR: root,
      HEX_DISABLE_UPDATES: "0",
      PATH: NodePath.join(root, "bin"),
    });
    expect(launch.env).toMatchObject({
      HOME: profile,
      CFFIXED_USER_HOME: profile,
      HEX_APPLICATION_SUPPORT_DIR: NodePath.join(profile, "support"),
      HEX_DISABLE_UPDATES: "1",
      PATH: "/usr/bin:/bin:/usr/sbin:/sbin",
    });
    expect(manifest.systemAppNames).toEqual([]);
    await NodeFSP.mkdir(profile, { recursive: true });
    await NodeFSP.symlink(root, NodePath.join(profile, "support"), "dir");
    await expect(manifest.syncProfile(profile, new Set(), { enabledMods: [] })).rejects.toThrow();
  });

  it("reports unsupported and blocks mutating operations when not on Apple silicon", async () => {
    const root = await makeTempDir();
    const apps = createNativeExternalApps(root, false, makeRunner("zed"));
    const status = await apps.status("zed");
    expect(status.supported).toBe(false);
    expect(status.installed).toBe(false);
    await expect(apps.install("zed")).rejects.toThrow(/Apple silicon/i);
    await expect(apps.launch("zed")).rejects.toThrow(/Apple silicon/i);
    await expect(apps.setMod("zed", "quiet-defaults", true)).rejects.toThrow(/Apple silicon/i);
    await expect(apps.prepareEdit("zed")).rejects.toThrow(/Apple silicon/i);
  });

  it("provisions OpenWhispr only after first Get and keeps the pin across Remove", async () => {
    const root = await makeTempDir();
    const id = "openwhispr";
    const manifest = NATIVE_EXTERNAL_APP_MANIFESTS[id];
    const base = NodePath.join(root, id);
    const floor = NodePath.join(base, "profile-version");
    const state = NodePath.join(base, "state.json");
    const payload = "synthetic installer";
    const fetchImpl = vi.fn(async () => new Response(payload));
    const separate = NodePath.join(root, "publisher", manifest.bundleName);
    const runner = makeRunner(id, { fetchImpl, systemSearchPaths: { openwhispr: [separate] } });
    const apps = createNativeExternalApps(root, true, runner, {
      ...NATIVE_EXTERNAL_APP_MANIFESTS,
      openwhispr: {
        ...manifest,
        minDarwinMajor: 0,
        maxDownloadBytes: payload.length,
        sha256: NodeCrypto.createHash("sha256").update(payload).digest("hex"),
      },
    });
    const beforePublish = vi.fn(() => {
      for (const path of [apps.profileDir(id), state, floor])
        expect(NodeFS.existsSync(path)).toBe(false);
    });
    expect(await apps.install(id, false, undefined, beforePublish)).toMatchObject({
      verified: true,
      version: manifest.version,
    });
    expect(beforePublish).toHaveBeenCalledOnce();
    expect(await NodeFSP.readFile(floor, "utf8")).toBe(manifest.version);
    const note = NodePath.join(openWhisprOrdinaryData(runner.accountHome!), "keep");
    await NodeFSP.writeFile(note, "untouched");
    expect((await apps.remove(id)).installed).toBe(false);
    expect(await NodeFSP.readFile(floor, "utf8")).toBe(manifest.version);
    await expect(NodeFSP.stat(state)).rejects.toMatchObject({ code: "ENOENT" });
    expect((await apps.install(id)).version).toBe(manifest.version);
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    const olderNote = NodePath.join(apps.profileDir(id), "data", "older");
    await NodeFSP.writeFile(olderNote, "older version");
    expect(await apps.install(id)).toMatchObject({ installed: true, earlierLibrary: true });
    expect(await NodeFSP.readFile(olderNote, "utf8")).toBe("older version");
    expect(await NodeFSP.readFile(note, "utf8")).toBe("untouched");
    await apps.remove(id);
    await createFakeBundle(separate, id, "1.12.10");
    await expect(apps.install(id)).rejects.toThrow(openWhisprSeparate);
    await NodeFSP.rename(separate, separate + ".moved");
    await expect(apps.install(id)).rejects.toThrow(/newer version/);
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    expect(await NodeFSP.readFile(note, "utf8")).toBe("untouched");
  });

  it("preserves rollback models and repairs a link after the account moves", async () => {
    const profile = await makeTempDir(),
      home = await makeTempDir(),
      moved = await makeTempDir();
    const cache = NodePath.join(profile, "home", ".cache");
    const link = NodePath.join(cache, "openwhispr");
    await NodeFSP.mkdir(link, { recursive: true });
    await NodeFSP.writeFile(NodePath.join(link, "model"), "local");
    await shareOpenWhisprCache(profile, home);
    const backup = (await NodeFSP.readdir(cache)).find((name) => name.startsWith("kept-models-"))!;
    expect(
      await NodeFSP.readFile(NodePath.join(cache, backup, "openwhispr", "model"), "utf8"),
    ).toBe("local");
    await NodeFSP.writeFile(NodePath.join(link, "keep"), "untouched");
    await shareOpenWhisprCache(profile, moved);
    expect(await NodeFSP.readlink(link)).toBe(NodePath.join(moved, ".cache", "openwhispr"));
    expect(
      await NodeFSP.readFile(NodePath.join(home, ".cache", "openwhispr", "keep"), "utf8"),
    ).toBe("untouched");
  });

  it("checks OpenWhispr caches, the CLI directory and registered apps before downloading", async () => {
    const base = await makeTempDir();
    const accountHome = await makeTempDir();
    const other = await makeTempDir();
    const place = {
      base,
      accountHome,
      applications: [],
      bundleId: "test",
      execFile: async () => ({ stdout: "[]" }),
    };
    for (const name of [".cache/openwhispr", ".openwhispr"]) {
      const folder = NodePath.join(accountHome, name);
      await NodeFSP.mkdir(folder, { recursive: true });
      expect(await checkOpenWhisprLibrary(place, true)).toBe(openWhisprOrdinaryData(accountHome));
      await NodeFSP.writeFile(NodePath.join(folder, "kept"), "original");
      expect(await checkOpenWhisprLibrary(place, true)).toBe(openWhisprOrdinaryData(accountHome));
      expect(await NodeFSP.readFile(NodePath.join(folder, "kept"), "utf8")).toBe("original");
      await NodeFSP.rename(folder, folder + "-saved");
    }
    const cache = NodePath.join(accountHome, ".cache");
    await NodeFSP.rename(cache, cache + "-saved");
    await NodeFSP.symlink(other, cache);
    expect(await checkOpenWhisprLibrary(place, true)).toBe(openWhisprOrdinaryData(accountHome));
    await NodeFSP.symlink(base, NodePath.join(other, "openwhispr"));
    await expect(checkOpenWhisprLibrary(place, true)).rejects.toThrow(openWhisprConflict);
    await NodeFSP.unlink(cache);
    await expect(
      checkOpenWhisprLibrary(
        { ...place, execFile: async () => ({ stdout: JSON.stringify([other]) }) },
        true,
      ),
    ).rejects.toThrow(openWhisprSeparate);
    for (const stdout of [
      "unknown",
      "{}",
      JSON.stringify([NodePath.join(accountHome, ".openwhispr-saved/kept/invalid")]),
    ]) {
      await expect(
        checkOpenWhisprLibrary({ ...place, execFile: async () => ({ stdout }) }, true),
      ).rejects.toThrow(/^Could not check for other copies of OpenWhispr\.$/);
    }
    expect(await NodeFSP.readdir(base)).toEqual([]);
  });

  it("resumes an interrupted OpenWhispr reservation only while the directory is empty", async () => {
    const base = await makeTempDir(),
      accountHome = await makeTempDir();
    const place = {
      base,
      accountHome,
      applications: [],
      bundleId: "test",
      execFile: async () => ({ stdout: "[]" }),
    };
    const library = openWhisprOrdinaryData(accountHome);
    await NodeFSP.mkdir(NodePath.join(base, "ordinary-reservation"));
    await NodeFSP.mkdir(library, { recursive: true });
    await NodeFSP.writeFile(NodePath.join(base, "ordinary-library"), "");
    const note = NodePath.join(library, "note");
    await NodeFSP.writeFile(note, "unclaimed");
    await expect(claimOpenWhisprLibrary(place, "1.12.8")).rejects.toThrow(openWhisprSeparate);
    await NodeFSP.unlink(note);
    await claimOpenWhisprLibrary(place, "1.12.8");
    await NodeFSP.rmdir(NodePath.join(base, "ordinary-reservation"));
    expect(await checkOpenWhisprLibrary(place, false)).toBe(library);
    await NodeFSP.rename(library, library + ".kept");
    expect(await checkOpenWhisprLibrary(place, false)).toBe(library);
    await NodeFSP.mkdir(library);
    expect(await checkOpenWhisprLibrary(place, false)).toBe(library);
  });

  it.each(["new", "private profile", "own library", "own copy"])(
    "chooses the OpenWhispr library on first Get for a %s account",
    async (account) => {
      const root = await makeTempDir();
      const id = "openwhispr";
      const manifest = NATIVE_EXTERNAL_APP_MANIFESTS[id];
      const payload = "synthetic installer";
      const separate = NodePath.join(root, "own", manifest.bundleName);
      const runner = makeRunner(id, {
        fetchImpl: async () => new Response(payload),
        systemSearchPaths: { openwhispr: [separate] },
      });
      const library = openWhisprOrdinaryData(runner.accountHome!);
      const managed = NodePath.join(root, id, manifest.bundleName);
      let command = "";
      const open = vi.fn();
      const apps = createNativeExternalApps(
        root,
        true,
        {
          ...runner,
          async execFile(file, args) {
            if (file === "/bin/ps")
              return {
                stdout: args.includes("lstart=")
                  ? "start"
                  : args.includes("command=")
                    ? command
                    : "S    " + command,
                stderr: "",
              };
            if (args[3] === openWhisprLaunchScript)
              return { stdout: String(process.pid), stderr: "" };
            if (file === "/usr/bin/open") {
              open(args);
              command = [
                NodePath.join(managed, "Contents/MacOS/OpenWhispr"),
                ...args.slice(args.indexOf("--args") + 1),
              ].join(" ");
            }
            return runner.execFile(file, args);
          },
        },
        {
          ...NATIVE_EXTERNAL_APP_MANIFESTS,
          openwhispr: {
            ...manifest,
            minDarwinMajor: 0,
            maxDownloadBytes: payload.length,
            sha256: NodeCrypto.createHash("sha256").update(payload).digest("hex"),
          },
        },
      );
      const profile = apps.profileDir(id);
      const note = NodePath.join(account === "own library" ? library : profile, "keep");
      if (account === "private profile" || account === "own library") {
        await NodeFSP.mkdir(NodePath.dirname(note), { recursive: true });
        await NodeFSP.writeFile(note, "untouched");
        // A kept private profile records the version that wrote it.
        if (account === "private profile")
          await NodeFSP.writeFile(NodePath.join(root, id, "profile-version"), manifest.version);
      }
      if (account === "own copy") await createFakeBundle(separate, id);
      if (account === "own copy" || account === "own library") {
        await expect(apps.install(id)).rejects.toThrow(openWhisprSeparate);
        expect(open).not.toHaveBeenCalled();
        expect(NodeFS.existsSync(profile)).toBe(false);
        expect(NodeFS.existsSync(managed)).toBe(false);
        if (account === "own library")
          expect(await NodeFSP.readFile(note, "utf8")).toBe("untouched");
        else expect(NodeFS.existsSync(separate)).toBe(true);
        return;
      }

      await apps.install(id);
      await apps.launch(id);
      const expected = account === "new" ? library : NodePath.join(profile, "data");
      expect(open.mock.calls[0]![0]).toContain("--user-data-dir=" + expected);
      expect(open.mock.calls[0]![0]).toContain("HOME=" + NodePath.join(profile, "home"));
      expect(await apps.runningPid(id)).toBe(process.pid);
      const cache = NodePath.join(profile, "home", ".cache", "openwhispr");
      if (account === "new")
        expect(await NodeFSP.readlink(cache)).toBe(
          NodePath.join(runner.accountHome!, ".cache", "openwhispr"),
        );
      else await expect(NodeFSP.lstat(cache)).rejects.toMatchObject({ code: "ENOENT" });

      command = "";
      if (account === "new") await NodeFSP.writeFile(NodePath.join(library, "keep"), "untouched");
      if (account === "new") {
        const marker = NodePath.join(root, id, "ordinary-library");
        await NodeFSP.unlink(marker);
        await expect(apps.launch(id)).rejects.toThrow(openWhisprConflict);
        expect(open).toHaveBeenCalledOnce();
        await NodeFSP.writeFile(marker, "damaged");
        await expect(apps.launch(id)).rejects.toThrow(openWhisprConflict);
      }
      await apps.remove(id);
      expect(
        await NodeFSP.readFile(account === "new" ? NodePath.join(library, "keep") : note, "utf8"),
      ).toBe("untouched");
      // A separate copy that appears later would share only the ordinary library.
      await createFakeBundle(separate, id);
      if (account === "new") await expect(apps.install(id)).rejects.toThrow(openWhisprSeparate);
      else expect((await apps.install(id)).installed).toBe(true);
    },
  );

  it("can remove the receipt and remaining app.asar after an interrupted OpenWhispr uninstall", async () => {
    const root = await makeTempDir();
    const id = "openwhispr";
    const manifest = NATIVE_EXTERNAL_APP_MANIFESTS[id];
    const base = NodePath.join(root, id);
    const apps = createNativeExternalApps(root, true, makeRunner(id), {
      ...NATIVE_EXTERNAL_APP_MANIFESTS,
      openwhispr: { ...manifest, minDarwinMajor: 0 },
    });
    const resources = NodePath.join(base, manifest.bundleName, "Contents", "Resources");
    const state = NodePath.join(base, "state.json");
    await NodeFSP.mkdir(resources, { recursive: true });
    await NodeFSP.writeFile(NodePath.join(resources, "app.asar"), "archive");
    await NodeFSP.writeFile(
      state,
      JSON.stringify({ source: "managed", version: manifest.version, enabledMods: [] }),
    );
    const profile = apps.profileDir(id);
    const home = NodePath.join(root, "account");
    const target = NodePath.join(home, "Library", "Keychains");
    await NodeFSP.mkdir(target, { recursive: true });
    const sentinel = NodePath.join(target, "sentinel");
    await NodeFSP.writeFile(sentinel, "preserve");
    await prepareOpenWhisprKeychains(profile, home);
    const link = NodePath.join(profile, "home", "Library", "Keychains");
    expect(await NodeFSP.readlink(link)).toBe(target);
    expect((await apps.remove(id)).installed).toBe(false);
    expect(await NodeFSP.readdir(base)).not.toContain(manifest.bundleName);
    expect((await NodeFSP.readdir(base)).some((name) => name.includes(".removing-"))).toBe(false);
    await expect(NodeFSP.stat(state)).rejects.toMatchObject({ code: "ENOENT" });
    expect(await NodeFSP.readlink(link)).toBe(target);
    expect(await NodeFSP.readFile(sentinel, "utf8")).toBe("preserve");
    expect(await NodeFSP.readFile(NodePath.join(base, "profile-version"), "utf8")).toBe(
      manifest.version,
    );
  });

  it("keeps existing OpenWhispr Keychains entries and refuses a redirected Library", async () => {
    const root = await makeTempDir();
    const profile = NodePath.join(root, "profile");
    const account = NodePath.join(root, "account");
    const library = NodePath.join(profile, "home", "Library");
    const link = NodePath.join(library, "Keychains");
    await NodeFSP.mkdir(link, { recursive: true });
    await prepareOpenWhisprKeychains(profile, account);
    expect((await NodeFSP.lstat(link)).isDirectory()).toBe(true);
    await NodeFSP.rmdir(link);
    const elsewhere = NodePath.join(root, "other");
    await NodeFSP.symlink(elsewhere, link, "dir");
    await prepareOpenWhisprKeychains(profile, account);
    expect(await NodeFSP.readlink(link)).toBe(elsewhere);
    await NodeFSP.unlink(link);
    await NodeFSP.rmdir(library);
    await NodeFSP.mkdir(elsewhere);
    await NodeFSP.symlink(elsewhere, library, "dir");
    await expect(prepareOpenWhisprKeychains(profile, account)).rejects.toThrow(/private Library/);
    expect(await NodeFSP.readdir(elsewhere)).toEqual([]);
  });

  it("never guesses the version of an orphaned OpenWhispr profile on Get", async () => {
    const root = await makeTempDir();
    const id = "openwhispr";
    const fetchImpl = vi.fn(async () => new Response(null, { status: 500 }));
    const apps = createNativeExternalApps(root, true, makeRunner(id, { fetchImpl }), {
      ...NATIVE_EXTERNAL_APP_MANIFESTS,
      openwhispr: { ...NATIVE_EXTERNAL_APP_MANIFESTS.openwhispr, minDarwinMajor: 0 },
    });
    await NodeFSP.mkdir(apps.profileDir(id), { recursive: true });
    await expect(apps.install(id)).rejects.toThrow(/version could not be verified/);
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(await NodeFSP.readdir(apps.profileDir(id))).toEqual([]);
  });

  it.each(["0", "1", "2"])("checks both OpenWhispr scripts with a text count of %s", (count) => {
    const path = "/Applications/OpenWhispr.app";
    const run = (script: string, argv: string[]) =>
      NodeVM.runInNewContext(script + "\nrun(argv)", {
        argv,
        delay: () => {},
        ObjC: { import: () => {}, unwrap: (value: string) => value },
        $: {
          NSRunningApplication: {
            runningApplicationsWithBundleIdentifier: () => ({
              count,
              objectAtIndex: () => ({
                bundleURL: { path },
                executableURL: { path: path + "/Contents/MacOS/OpenWhispr" },
                processIdentifier: 42,
              }),
            }),
          },
        },
      });
    expect(run(openWhisprOwnerScript, ["test"])).toBe(
      count === "0" ? "0" : count === "1" ? "42" : "multiple",
    );
    expect(run(openWhisprLaunchScript, ["test", path, "OpenWhispr"])).toBe(
      count === "1" ? "42" : "",
    );
  });

  // Read-only checks against AppKit. Never launch, activate or send events to another app.
  // Run on macOS CI or opt in locally with OPENWHISPR_JXA_E2E=1.
  describe.runIf(
    HostProcess.Platform.defaultValue() === "darwin" &&
      (process.env.GITHUB_ACTIONS === "true" || process.env.OPENWHISPR_JXA_E2E === "1"),
  )("OpenWhispr JXA on macOS", () => {
    const query = async (script: string, ...args: string[]) => {
      const { stdout } = await execFileAsync(
        "/usr/bin/osascript",
        ["-l", "JavaScript", "-e", script, ...args],
        { timeout: 12000 },
      );
      return stdout.trim();
    };
    const finder = "/System/Library/CoreServices/Finder.app";
    const absent = "invalid.agent-native.no-running-application";

    it("accepts an absent owner and never invents a launch PID", async () => {
      expect(await query(openWhisprOwnerScript, absent)).toBe("0");
      expect(await query(openWhisprLaunchScript, absent, finder, "Finder")).toBe("");
    });

    it("identifies the same running Finder by identifier, path and executable", async (context) => {
      const pid = await query(openWhisprOwnerScript, "com.apple.finder");
      if (pid === "0") context.skip("No running Finder in this macOS session");
      expect(Number(pid)).toBeGreaterThan(1);
      expect(await query(openWhisprLaunchScript, "com.apple.finder", finder, "Finder")).toBe(pid);
    });
  });

  it("refuses an external OpenWhispr before creating a profile or launch record", async () => {
    const root = await makeTempDir();
    const id = "openwhispr";
    const manifest = NATIVE_EXTERNAL_APP_MANIFESTS[id];
    const managed = NodePath.join(root, id, manifest.bundleName);
    await createFakeBundle(managed, id);
    const runner = makeRunner(id);
    const spawn = vi.fn(runner.spawn);
    let matchingId = true;
    const execFile = vi.fn<NativeExternalRunner["execFile"]>(async (file, args) => {
      if (file !== "/usr/bin/osascript") return runner.execFile(file, args);
      expect(args[4]).toBe(manifest.bundleId);
      const stdout: string = NodeVM.runInNewContext(args[3] + "\nrun(argv)", {
        argv: args.slice(4),
        ObjC: { import: () => {}, unwrap: (value: string) => value },
        $: {
          NSWorkspace: {
            sharedWorkspace: {
              runningApplications: {
                count: "1",
                objectAtIndex: () => ({ bundleURL: { path: managed } }),
              },
            },
          },
          NSRunningApplication: {
            runningApplicationsWithBundleIdentifier: () => ({
              count: matchingId ? "1" : "0",
              objectAtIndex: () => ({ processIdentifier: process.pid }),
            }),
          },
        },
      });
      return { stdout, stderr: "" };
    });
    const apps = createNativeExternalApps(
      root,
      true,
      { ...runner, execFile, spawn },
      { ...NATIVE_EXTERNAL_APP_MANIFESTS, openwhispr: { ...manifest, minDarwinMajor: 0 } },
    );
    await expect(apps.launch(id)).rejects.toThrow(/Quit OpenWhispr first.*Launch at login.*notes/);
    await expect(apps.remove(id)).rejects.toThrow(
      /Quit OpenWhispr first, then uninstall.*Launch at login.*notes/,
    );
    matchingId = false;
    await expect(apps.remove(id)).rejects.toThrow(/then uninstall/);
    expect(await apps.runningPid(id)).toBeUndefined();
    expect(await NodeFSP.readdir(NodePath.join(root, id))).toEqual([manifest.bundleName]);
    expect(spawn).not.toHaveBeenCalled();
    expect(execFile.mock.calls.some(([file]) => file === "/usr/bin/open")).toBe(false);
  });

  it("leaves an unverified bundle without an OpenWhispr receipt alone", async () => {
    const root = await makeTempDir();
    const id = "openwhispr";
    const manifest = NATIVE_EXTERNAL_APP_MANIFESTS[id];
    const managed = NodePath.join(root, id, manifest.bundleName);
    const apps = createNativeExternalApps(root, true, makeRunner(id), {
      ...NATIVE_EXTERNAL_APP_MANIFESTS,
      openwhispr: { ...manifest, minDarwinMajor: 0 },
    });
    await createFakeBundle(managed, id, "1.13.0", "other.bundle");
    await expect(apps.remove(id)).rejects.toThrow(/Could not identify/);
    expect((await NodeFSP.stat(managed)).isDirectory()).toBe(true);
  });

  it("preserves a newer signed OpenWhispr and never reopens its profile with the pin", async () => {
    const root = await makeTempDir();
    const id = "openwhispr";
    const manifest = NATIVE_EXTERNAL_APP_MANIFESTS[id];
    const managed = NodePath.join(root, id, manifest.bundleName);
    const fetchImpl = vi.fn(async () => new Response(null, { status: 500 }));
    const runner = makeRunner(id);
    const open = vi.fn();
    const prepare = vi.fn(async () => "/test/tools");
    const start = vi.fn(async () => {});
    const stop = vi.fn();
    let command = "";
    const apps = createNativeExternalApps(
      root,
      true,
      {
        ...runner,
        fetchImpl,
        createStoreTool: () => ({ prepare, start, stop }),
        async execFile(file, args) {
          if (file === "/usr/bin/osascript")
            return { stdout: command ? String(process.pid) : "0", stderr: "" };
          if (file === "/usr/bin/open") {
            open(args);
            command = [
              NodePath.join(managed, "Contents/MacOS/OpenWhispr"),
              ...args.slice(args.indexOf("--args") + 1),
            ].join(" ");
          }
          if (file === "/bin/ps") {
            const stdout = args.includes("lstart=") ? "start" : command;
            return { stdout, stderr: "" };
          }
          return runner.execFile(file, args);
        },
      },
      { ...NATIVE_EXTERNAL_APP_MANIFESTS, openwhispr: { ...manifest, minDarwinMajor: 0 } },
    );
    await createFakeBundle(managed, id);
    for (const mod of manifest.mods) await apps.setMod(id, mod.id, true);
    prepare.mockClear();
    await createFakeBundle(managed, id, "1.12.10");
    expect(await apps.status(id)).toMatchObject({ version: "1.12.10", enabledMods: [] });
    expect(await NodeFSP.readFile(NodePath.join(root, id, "profile-version"), "utf8")).toBe(
      "1.12.10",
    );
    expect(await apps.install(id)).toMatchObject({
      installed: true,
      verified: true,
      version: "1.12.10",
      enabledMods: [],
    });
    const note = NodePath.join(apps.profileDir(id), "data", "keep");
    await NodeFSP.writeFile(note, "untouched");
    for (const mod of manifest.mods)
      await expect(apps.setMod(id, mod.id, true)).rejects.toThrow(/compatible Desktop/);
    expect(await apps.launch(id)).toMatchObject({ running: true, enabledMods: [] });
    expect(open).toHaveBeenCalledOnce();
    expect(prepare).not.toHaveBeenCalled();
    expect(start).not.toHaveBeenCalled();
    expect(stop).toHaveBeenCalled();
    command = "";
    await apps.remove(id);
    await expect(apps.install(id)).rejects.toThrow(/newer version/);
    await createFakeBundle(managed, id);
    await expect(apps.launch(id)).rejects.toThrow(/newer version/);
    expect(await NodeFSP.readFile(note, "utf8")).toBe("untouched");
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(open).toHaveBeenCalledOnce();
  });

  it.each(["team", "bundle", "signature", "notarization", "Gatekeeper", "version"])(
    "blocks use on OpenWhispr %s failure but can uninstall without losing the profile",
    async (failure) => {
      const root = await makeTempDir();
      const id = "openwhispr";
      const manifest = NATIVE_EXTERNAL_APP_MANIFESTS[id];
      const managed = NodePath.join(root, id, manifest.bundleName);
      const fetchImpl = vi.fn(async () => new Response(null, { status: 500 }));
      const runner = makeRunner(id);
      let trusted = true;
      const execFile = vi.fn<NativeExternalRunner["execFile"]>(async (file, args) => {
        if (file === "/usr/bin/osascript") return { stdout: "0", stderr: "" };
        if (!trusted) {
          if (failure === "team" && args.includes("-dv"))
            return {
              stdout: "",
              stderr: "Identifier=" + manifest.bundleId + "\nTeamIdentifier=OTHER",
            };
          if (
            (failure === "signature" && args.includes("--strict")) ||
            (failure === "notarization" && args.includes("--check-notarization")) ||
            (failure === "Gatekeeper" && file === "/usr/sbin/spctl")
          )
            throw new Error("refused");
        }
        return runner.execFile(file, args);
      });
      const apps = createNativeExternalApps(
        root,
        true,
        {
          ...runner,
          fetchImpl,
          execFile,
          createStoreTool: () => ({
            prepare: async () => "/test/tools",
            start: vi.fn(async () => {}),
            stop: vi.fn(),
          }),
        },
        { ...NATIVE_EXTERNAL_APP_MANIFESTS, openwhispr: { ...manifest, minDarwinMajor: 0 } },
      );
      await createFakeBundle(managed, id, "1.13.0");
      expect((await apps.install(id)).verified).toBe(true);
      const note = NodePath.join(apps.profileDir(id), "data", "keep");
      await NodeFSP.writeFile(note, "untouched");
      trusted = false;
      if (failure === "bundle") await createFakeBundle(managed, id, "1.13.0", "other.bundle");
      if (failure === "version") await createFakeBundle(managed, id, "1.13.0-beta");
      const plist = NodePath.join(managed, "Contents", "Info.plist");
      const original = await NodeFSP.readFile(plist, "utf8");
      await expect(apps.install(id)).rejects.toThrow(/Both tools are off/);
      await expect(apps.launch(id)).rejects.toThrow(/Both tools are off/);
      for (const mod of manifest.mods)
        await expect(apps.setMod(id, mod.id, true)).rejects.toThrow(/Both tools are off/);
      expect(await apps.status(id)).toMatchObject({ verified: false, enabledMods: [] });
      expect(await NodeFSP.readFile(plist, "utf8")).toBe(original);
      expect((await apps.remove(id)).installed).toBe(false);
      await expect(NodeFSP.stat(managed)).rejects.toMatchObject({ code: "ENOENT" });
      expect(await NodeFSP.readFile(note, "utf8")).toBe("untouched");
      await expect(apps.install(id)).rejects.toThrow(/newer version/);
      expect(fetchImpl).not.toHaveBeenCalled();
      expect(execFile.mock.calls.some(([file]) => file === "/usr/bin/open")).toBe(false);
      expect(execFile.mock.calls.some(([file]) => file === "/usr/bin/xattr")).toBe(false);
    },
  );

  it("binds OpenWhispr file tools only to the verified Launch Services instance", async () => {
    const root = await makeTempDir();
    const id = "openwhispr";
    const manifest = NATIVE_EXTERNAL_APP_MANIFESTS[id];
    const managed = NodePath.join(root, id, manifest.bundleName);
    const helpers = new Map<string, { start: () => Promise<void>; stop: () => void }>();
    const runner = makeRunner(id, {
      createStoreTool: (_bundle, _profile, slug) => {
        const helper = {
          prepare: async () => "/test/store-tools",
          start: vi.fn(async () => {}),
          stop: vi.fn(),
        };
        helpers.set(slug, helper);
        return helper;
      },
    });
    let command = "";
    let started = "initial start";
    let copies = 0;
    let scans = 0;
    let notarized = false;
    const open = vi.fn();
    expect(manifest.minDarwinMajor).toBe(21);
    const apps = createNativeExternalApps(
      root,
      true,
      {
        ...runner,
        spawn: () => {
          throw new Error("Expected Launch Services.");
        },
        async execFile(file, args) {
          if (file === "/bin/ps") {
            const output = args.includes("lstart=")
              ? started
              : args.includes("command=")
                ? command
                : "S    " + command;
            return { stdout: output, stderr: "" };
          }
          if (file === "/usr/bin/osascript") {
            if (args.length === 5 && args[4] === manifest.bundleId) scans++;
            if (args[3] === openWhisprLaunchScript)
              expect(args.slice(4)).toEqual([manifest.bundleId, managed, "OpenWhispr"]);
            return { stdout: String(command ? process.pid : copies), stderr: "" };
          }
          if (file === "/usr/bin/open") {
            open(args);
            command = [
              NodePath.join(managed, "Contents/MacOS/OpenWhispr"),
              ...args.slice(args.indexOf("--args") + 1),
            ].join(" ");
          }
          if (args.includes("--check-notarization") && !notarized) throw new Error("unnotarized");
          return runner.execFile(file, args);
        },
      },
      {
        ...NATIVE_EXTERNAL_APP_MANIFESTS,
        openwhispr: { ...manifest, minDarwinMajor: 0 },
      },
    );
    // Without a managed copy there is nothing to adopt, so no process scan runs.
    expect((await apps.status(id)).installed).toBe(false);
    expect(scans).toBe(0);
    await createFakeBundle(managed, id, "1.12.9");
    expect((await apps.status(id)).installed).toBe(false);
    await createFakeBundle(managed, id);
    await expect(apps.launch(id)).rejects.toThrow(/verify/);
    notarized = true;
    copies = 1;
    await expect(apps.launch(id)).rejects.toThrow(/Quit OpenWhispr first/);
    expect(open).not.toHaveBeenCalled();
    copies = 0;
    const profile = apps.profileDir(id);
    const data = NodePath.join(profile, "data");
    await NodeFSP.mkdir(data, { recursive: true });
    const preferences = NodePath.join(data, "Preferences");
    const originalPreferences = JSON.stringify({ example: "keep me" });
    await NodeFSP.writeFile(preferences, originalPreferences);
    await apps.launch(id);
    expect(await NodeFSP.readlink(NodePath.join(profile, "home", "Library", "Keychains"))).toBe(
      NodePath.join(runner.accountHome!, "Library", "Keychains"),
    );
    const launchArgs: readonly string[] = open.mock.calls[0]![0];
    const separator = launchArgs.indexOf("--args");
    const disabled = launchArgs.indexOf("DISABLE_UPDATE_CHECK=1");
    expect(disabled).toBeGreaterThan(0);
    expect(disabled).toBeLessThan(separator);
    expect(launchArgs[disabled - 1]).toBe("--env");
    expect(launchArgs.filter((arg) => arg.startsWith("DISABLE_UPDATE_CHECK="))).toEqual([
      "DISABLE_UPDATE_CHECK=1",
    ]);
    expect(await NodeFSP.readFile(preferences, "utf8")).toBe(originalPreferences);
    const home = NodePath.join(profile, "home");
    expect(open).toHaveBeenCalledWith(
      expect.arrayContaining([
        "-n",
        "-a",
        managed,
        "--env",
        "HOME=" + home,
        "CFFIXED_USER_HOME=" + home,
        "TMPDIR=" + NodePath.join(profile, "tmp") + NodePath.sep,
        "--user-data-dir=" + NodePath.join(profile, "data"),
      ]),
    );
    expect(await apps.runningPid(id)).toBe(process.pid);
    const launched = NodePath.join(root, id, "runtime", "launched.json");
    for (const order of [
      ["caption-check", "transcript-corrections"],
      ["transcript-corrections", "caption-check"],
    ] as const) {
      for (const slug of order) {
        await apps.setMod(id, slug, true);
        expect(helpers.get(slug)?.start).toHaveBeenCalledWith(process.pid, managed);
      }
      for (const slug of order) {
        await apps.setMod(id, slug, false);
        expect(helpers.get(slug)?.stop).toHaveBeenCalled();
      }
    }
    await expect(apps.remove(id)).rejects.toThrow(/Quit/);
    const original = command;
    command = NodePath.join(managed, "Contents/MacOS/OpenWhispr");
    expect(await apps.runningPid(id)).toBeUndefined();
    for (const attempt of [
      () => apps.launch(id),
      () => apps.install(id),
      () => apps.setMod(id, "caption-check", true),
      () => apps.remove(id),
    ])
      await expect(attempt()).rejects.toThrow(/Quit OpenWhispr first.*Launch at login.*notes/);
    expect(open).toHaveBeenCalledOnce();
    expect(await NodeFSP.readFile(preferences, "utf8")).toBe(originalPreferences);
    command = original;
    started = "replacement start";
    expect(await apps.runningPid(id)).toBeUndefined();

    // The guest restarts itself: a new process ID with the same command.
    started = "initial start";
    await apps.setMod(id, "caption-check", true);
    const toolStart = vi.mocked(helpers.get("caption-check")!.start);
    toolStart.mockClear();
    const record = JSON.parse(await NodeFSP.readFile(launched, "utf8")) as { pid: number };
    await NodeFSP.rm(launched);
    expect(await apps.runningPid(id)).toBeUndefined();
    const previous = { ...record, pid: 2_147_483_646 };
    await NodeFSP.writeFile(launched, JSON.stringify({ ...previous, source: "system" }));
    expect(await apps.runningPid(id)).toBeUndefined();
    await NodeFSP.writeFile(launched, JSON.stringify(previous));
    await apps.launch(id);
    expect(toolStart).toHaveBeenCalledWith(process.pid, managed);
    expect(await apps.runningPid(id)).toBe(process.pid);
    expect(open).toHaveBeenCalledOnce();
    await expect(apps.remove(id)).rejects.toThrow(/Quit/);
  });

  it.each(["meetily", "openwhispr"] as const)(
    "cancels an active %s installer before publishing",
    async (id) => {
      const root = await makeTempDir();
      const controller = new AbortController();
      const publish = vi.fn();
      const fetchImpl = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
        expect(init?.signal).toBeDefined();
        return new Response(
          new ReadableStream({
            pull(stream) {
              stream.enqueue(new Uint8Array(100));
              controller.abort();
            },
          }),
        );
      });
      const apps = createNativeExternalApps(root, true, makeRunner(id, { fetchImpl }), {
        ...NATIVE_EXTERNAL_APP_MANIFESTS,
        [id]: { ...NATIVE_EXTERNAL_APP_MANIFESTS[id], minDarwinMajor: 0 },
      });
      await expect(
        apps.install(id, id === "meetily", controller.signal, publish),
      ).rejects.toMatchObject({ name: "AbortError" });
      expect(fetchImpl).toHaveBeenCalledOnce();
      expect(publish).not.toHaveBeenCalled();
      expect(
        (await NodeFSP.readdir(NodePath.join(root, id))).filter((name) =>
          name.startsWith(".install-"),
        ),
      ).toEqual([]);
      expect((await apps.status(id)).installed).toBe(false);
    },
  );

  it("checks Yogurt's full setup space before fetching even the installer", async () => {
    const root = await makeTempDir();
    const fetchImpl = vi.fn(async () => new Response("test", { status: 503 }));
    const apps = createNativeExternalApps(root, true, makeRunner("yogurt", { fetchImpl }), {
      ...NATIVE_EXTERNAL_APP_MANIFESTS,
      yogurt: { ...NATIVE_EXTERNAL_APP_MANIFESTS.yogurt, minDarwinMajor: 0 },
    });
    const fs = await NodeFSP.statfs(root);
    using space = vi
      .spyOn(NodeFS.promises, "statfs")
      .mockResolvedValueOnce({ ...fs, bsize: 1000, bavail: 17_999_999 } as never)
      .mockResolvedValueOnce({ ...fs, bsize: 1000, bavail: 18_000_000 } as never);
    await expect(apps.install("yogurt")).rejects.toThrow(
      "Yogurt needs 18 GB free before setup. Free up space and try again.",
    );
    expect(fetchImpl).not.toHaveBeenCalled();
    await expect(apps.install("yogurt")).rejects.toThrow(/503/);
    expect(fetchImpl).toHaveBeenCalled();
    expect(space).toHaveBeenCalledTimes(2);
  });

  it("checks disk space before downloading the Meetily installer", async () => {
    const root = await makeTempDir();
    const fetchImpl = vi.fn(async () => new Response());
    const apps = createNativeExternalApps(root, true, makeRunner("meetily", { fetchImpl }), {
      ...NATIVE_EXTERNAL_APP_MANIFESTS,
      meetily: {
        ...NATIVE_EXTERNAL_APP_MANIFESTS.meetily,
        maxDownloadBytes: Number.MAX_SAFE_INTEGER,
      },
    });
    await expect(apps.install("meetily", true)).rejects.toThrow("Not enough space");
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("never reinstalls an absent app through model repair", async () => {
    const fetchImpl = vi.fn(async () => new Response());
    const apps = createNativeExternalApps(
      await makeTempDir(),
      true,
      makeRunner("meetily", { fetchImpl }),
    );
    await expect(apps.install("meetily", true, undefined, undefined, true)).rejects.toThrow(
      "Reinstall Meetily",
    );
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("rejects SHA-256 mismatch, oversized installers and invalid Apple Developer ID signatures", async () => {
    const root = await makeTempDir();
    const stages: Array<string | null> = [];
    const badHash = createNativeExternalApps(
      root,
      true,
      makeRunner("ghostty", {
        fetchImpl: async () => new Response(Buffer.from("wrong bytes"), { status: 200 }),
        onStage: (_id, stage) => stages.push(stage),
      }),
    );
    await expect(badHash.install("ghostty")).rejects.toThrow(/SHA-256 mismatch/);
    expect(stages).toEqual(["downloading", null]);

    const payload = Buffer.from("ghostty-dmg");
    const matchingDigest = NodeCrypto.createHash("sha256").update(payload).digest("hex");
    const matchingManifests = {
      ...NATIVE_EXTERNAL_APP_MANIFESTS,
      ghostty: {
        ...NATIVE_EXTERNAL_APP_MANIFESTS.ghostty,
        sha256: matchingDigest,
        maxDownloadBytes: 1024,
      },
    };

    const oversized = createNativeExternalApps(
      root,
      true,
      makeRunner("ghostty", {
        fetchImpl: async () => new Response(Buffer.alloc(2048, 1), { status: 200 }),
      }),
      matchingManifests,
    );
    await expect(oversized.install("ghostty")).rejects.toThrow(/exceeds size limit/i);

    // Matching digest reaches codesign verification and rejects an untrusted TeamIdentifier.
    const codesignCalls: string[][] = [];
    const badTeam = createNativeExternalApps(
      root,
      true,
      makeRunner("ghostty", {
        fetchImpl: async () => new Response(payload, { status: 200 }),
        execFile: async (file, args) => {
          if (file === "/usr/bin/codesign") {
            codesignCalls.push([...args]);
            if (args[0] === "-dv") {
              return {
                stdout: "",
                stderr: "Identifier=com.mitchellh.ghostty\nTeamIdentifier=WRONGTEAM1\n",
              };
            }
          }
          if (file === "/usr/bin/ditto") {
            await createFakeBundle(args[1]!, "ghostty");
          }
          return { stdout: "", stderr: "" };
        },
      }),
      matchingManifests,
    );
    await expect(badTeam.install("ghostty")).rejects.toThrow(/Apple Developer ID verification/);
    expect(codesignCalls.some((call) => call[0] === "-dv")).toBe(true);
    expect(
      await NodeFSP.stat(NodePath.join(root, "ghostty", "Ghostty.app")).then(
        () => true,
        () => false,
      ),
    ).toBe(false);

    // Matching digest + matching TeamIdentifier still rejects when --verify --deep --strict fails.
    let strictVerifyReached = false;
    const badStrictVerify = createNativeExternalApps(
      root,
      true,
      makeRunner("ghostty", {
        fetchImpl: async () => new Response(payload, { status: 200 }),
        execFile: async (file, args) => {
          if (file === "/usr/bin/codesign") {
            if (args[0] === "-dv") {
              return {
                stdout: "",
                stderr: `Identifier=${NATIVE_EXTERNAL_APP_MANIFESTS.ghostty.bundleId}\nTeamIdentifier=${NATIVE_EXTERNAL_APP_MANIFESTS.ghostty.teamId}\n`,
              };
            }
            if (args[0] === "--verify") {
              strictVerifyReached = true;
              throw new Error("sealed resource missing or invalid");
            }
          }
          if (file === "/usr/bin/ditto") {
            await createFakeBundle(args[1]!, "ghostty");
          }
          return { stdout: "", stderr: "" };
        },
      }),
      matchingManifests,
    );
    await expect(badStrictVerify.install("ghostty")).rejects.toThrow(
      /Apple Developer ID verification/,
    );
    expect(strictVerifyReached).toBe(true);

    const systemDir = await makeTempDir();
    const badSystemBundle = NodePath.join(systemDir, "Zed.app");
    await createFakeBundle(badSystemBundle, "zed");
    const unverifiedSystem = createNativeExternalApps(
      root,
      true,
      makeRunner("zed", {
        systemSearchPaths: { zed: [badSystemBundle], ghostty: [] },
        execFile: async (file, args) => {
          if (file === "/usr/bin/codesign" && args[0] === "-dv") {
            return {
              stdout: "",
              stderr: "Identifier=dev.zed.Zed\nTeamIdentifier=UNTRUSTED0\n",
            };
          }
          return { stdout: "", stderr: "" };
        },
      }),
    );
    expect((await unverifiedSystem.status("zed")).installed).toBe(false);
  });

  it.each(["brave", "zen"] as const)(
    "opens %s on the next try after its signature check fails once",
    async (id) => {
      const root = await makeTempDir();
      const systemApp = NodePath.join(root, "system", `${id}.app`);
      await createFakeBundle(systemApp, id);
      let failing = true;
      let command = "";
      const runner = makeRunner(id);
      const spawn = vi.fn((file: string, args: readonly string[]) => {
        command = [file, ...args].join(" ");
        return { pid: process.pid };
      });
      const apps = createNativeExternalApps(root, true, {
        ...runner,
        systemSearchPaths: { ...runner.systemSearchPaths, [id]: [systemApp] },
        spawn,
        execFile: async (file, args) => {
          if (failing && file === "/usr/bin/codesign" && args[0] === "--verify")
            throw new Error("codesign was interrupted");
          if (file === "/bin/ps") return { stdout: command && `S    ${command}`, stderr: "" };
          return runner.execFile(file, args);
        },
      });

      await expect(apps.launch(id)).rejects.toThrow(/^Could not verify .+ reinstall it\.$/);
      failing = false;
      await expect(apps.launch(id)).resolves.toMatchObject({ running: true });
      expect(spawn).toHaveBeenCalledTimes(1);
    },
  );

  it("reuses a verified system Zed install without copying or deleting it and isolates --user-data-dir", async () => {
    const root = await makeTempDir();
    const systemDir = await makeTempDir();
    const systemApp = NodePath.join(systemDir, "Zed.app");
    await createFakeBundle(systemApp, "zed", "1.33.0");

    const spawned: Array<{ file: string; args: readonly string[]; env: NodeJS.ProcessEnv }> = [];
    const execCalls: Array<{ file: string; args: readonly string[] }> = [];
    const apps = createNativeExternalApps(
      root,
      true,
      makeRunner("zed", {
        systemSearchPaths: { zed: [systemApp], ghostty: [] },
        execFile: async (file, args) => {
          execCalls.push({ file, args });
          if (file === "/usr/bin/codesign" && args[0] === "-dv") {
            return {
              stdout: "",
              stderr: `Identifier=${NATIVE_EXTERNAL_APP_MANIFESTS.zed.bundleId}\nTeamIdentifier=${NATIVE_EXTERNAL_APP_MANIFESTS.zed.teamId}\n`,
            };
          }
          if (file === "/bin/ps") {
            return {
              stdout: `${systemApp}/Contents/MacOS/zed --user-data-dir ${apps.profileDir("zed")}\n`,
              stderr: "",
            };
          }
          return { stdout: "", stderr: "" };
        },
        spawn: (file, args, env) => {
          spawned.push({ file, args, env });
          return { pid: process.pid };
        },
      }),
    );

    const installed = await apps.install("zed");
    expect(installed.installed).toBe(true);
    expect(installed.source).toBe("system");
    expect(installed.verified).toBe(true);
    expect(installed.appPath).toBe(systemApp);

    const launched = await apps.launch("zed");
    expect(launched.running).toBe(true);
    expect(spawned).toHaveLength(1);
    expect(spawned[0]!.file).toBe(NodePath.join(systemApp, "Contents", "MacOS", "zed"));
    expect(spawned[0]!.args).toEqual(["--user-data-dir", apps.profileDir("zed")]);
    await apps.launch("zed");
    expect(spawned).toHaveLength(1);
    expect(
      execCalls.some(
        ({ file, args }) =>
          file === "/usr/bin/osascript" &&
          args.at(-1) === spawned[0]!.file &&
          args.at(-2) === String(process.pid),
      ),
    ).toBe(true);
    // Never call `open -a` against a system bundle.
    expect(execCalls.some((c) => c.file === "/usr/bin/open")).toBe(false);

    // Removing from Agent Native never deletes a system install.
    await apps.remove("zed");
    const stillExists = await NodeFSP.stat(systemApp).then(
      () => true,
      () => false,
    );
    expect(stillExists).toBe(true);
  });

  it("rejects incompatible older system Zed (e.g. 0.174.6 without --user-data-dir) and installs isolated managed Zed instead", async () => {
    const root = await makeTempDir();
    const systemDir = await makeTempDir();
    const oldSystemApp = NodePath.join(systemDir, "Zed.app");
    await createFakeBundle(oldSystemApp, "zed", "0.174.6");

    const payload = Buffer.from("zed-1.33.0-dmg");
    const matchingManifests = {
      ...NATIVE_EXTERNAL_APP_MANIFESTS,
      zed: {
        ...NATIVE_EXTERNAL_APP_MANIFESTS.zed,
        sha256: NodeCrypto.createHash("sha256").update(payload).digest("hex"),
      },
    };
    const apps = createNativeExternalApps(
      root,
      true,
      makeRunner("zed", {
        systemSearchPaths: { zed: [oldSystemApp], ghostty: [] },
        fetchImpl: async () => new Response(payload, { status: 200 }),
      }),
      matchingManifests,
    );

    // Incompatible 0.174.6 system install must not be accepted as ready.
    expect((await apps.status("zed")).installed).toBe(false);

    // install() must leave the older system install untouched and install the verified managed 1.33.0 bundle.
    const installed = await apps.install("zed");
    expect(installed.installed).toBe(true);
    expect(installed.source).toBe("managed");
    expect(installed.version).toBe("1.33.0");
    expect(installed.appPath).toBe(NodePath.join(root, "zed", "Zed.app"));
    expect(
      await NodeFSP.readFile(NodePath.join(oldSystemApp, "Contents", "Info.plist"), "utf8"),
    ).toContain("0.174.6");
  });

  it("reports launch failure on immediate non-zero exit (code 2) and never reports running true for exited or zombie processes", async () => {
    const root = await makeTempDir();
    const managedApp = NodePath.join(root, "zed", "Zed.app");
    await createFakeBundle(managedApp, "zed", "1.33.0");

    // 1. Immediate exit code 2 (e.g. unsupported --user-data-dir) must reject launch and keep running false.
    const failingLaunch = createNativeExternalApps(
      root,
      true,
      makeRunner("zed", {
        startupCheckMs: 50,
        spawn: () => ({
          pid: process.pid,
          once: (event, listener) => {
            if (event === "exit") queueMicrotask(() => listener(2, null));
          },
        }),
      }),
    );
    await expect(failingLaunch.launch("zed")).rejects.toThrow(/exited immediately \(code 2\)/i);
    expect((await failingLaunch.status("zed")).running).toBe(false);

    // 2. Immediate exit 0 must not record a dead PID as running.
    const quickZero = createNativeExternalApps(
      root,
      true,
      makeRunner("zed", {
        startupCheckMs: 50,
        spawn: () => ({
          pid: process.pid,
          once: (event, listener) => {
            if (event === "exit") queueMicrotask(() => listener(0, null));
          },
        }),
      }),
    );
    const afterZero = await quickZero.launch("zed");
    expect(afterZero.running).toBe(false);

    // 3. Zombie (Z) process reported by ps must be treated as not running.
    const zombieApp = createNativeExternalApps(
      root,
      true,
      makeRunner("zed", {
        startupCheckMs: 0,
        execFile: async (file, args) => {
          if (file === "/usr/bin/codesign" && args[0] === "-dv") {
            return {
              stdout: "",
              stderr: `Identifier=${NATIVE_EXTERNAL_APP_MANIFESTS.zed.bundleId}\nTeamIdentifier=${NATIVE_EXTERNAL_APP_MANIFESTS.zed.teamId}\n`,
            };
          }
          if (file === "/bin/ps") {
            return {
              stdout: `Z+ ${managedApp}/Contents/MacOS/zed --user-data-dir ${zombieApp.profileDir("zed")}\n`,
              stderr: "",
            };
          }
          return { stdout: "", stderr: "" };
        },
        spawn: () => ({ pid: process.pid }),
      }),
    );
    const afterZombie = await zombieApp.launch("zed");
    expect(afterZombie.running).toBe(false);
  });

  it("applies and reverts Zed starter mods inside the isolated profile while preserving user edits", async () => {
    const root = await makeTempDir();
    const systemDir = await makeTempDir();
    const systemApp = NodePath.join(systemDir, "Zed.app");
    await createFakeBundle(systemApp, "zed");

    const apps = createNativeExternalApps(
      root,
      true,
      makeRunner("zed", { systemSearchPaths: { zed: [systemApp], ghostty: [] } }),
    );
    const configDir = NodePath.join(apps.profileDir("zed"), "config");
    const settingsPath = NodePath.join(configDir, "settings.json");
    const tasksPath = NodePath.join(configDir, "tasks.json");

    await NodeFSP.mkdir(configDir, { recursive: true });
    await NodeFSP.writeFile(
      settingsPath,
      JSON.stringify({ theme: "One Dark", format_on_save: "off", buffer_font_size: 15 }, null, 2),
    );
    await NodeFSP.writeFile(
      tasksPath,
      JSON.stringify([{ label: "User task", command: "echo", args: ["hi"] }], null, 2),
    );

    const afterQuiet = await apps.setMod("zed", "quiet-defaults", true);
    expect(afterQuiet.enabledMods).toEqual(["quiet-defaults"]);
    const settingsWithMod = JSON.parse(await NodeFSP.readFile(settingsPath, "utf8")) as Record<
      string,
      unknown
    >;
    expect(settingsWithMod.theme).toBe("One Dark");
    expect(settingsWithMod.buffer_font_size).toBe(15);
    expect(settingsWithMod.format_on_save).toBe("on");
    expect(settingsWithMod.autosave).toBe("on_focus_change");
    expect(settingsWithMod.telemetry).toEqual({ diagnostics: false, metrics: false });
    expect(settingsWithMod.minimap).toEqual({ show: "never" });

    // User manually overrides autosave while the mod is enabled; reverting must preserve it.
    settingsWithMod.autosave = "on_window_change";
    await NodeFSP.writeFile(settingsPath, JSON.stringify(settingsWithMod, null, 2));

    const afterTasks = await apps.setMod("zed", "agent-tasks", true);
    expect(afterTasks.enabledMods).toEqual(["quiet-defaults", "agent-tasks"]);
    const tasksWithMod = JSON.parse(await NodeFSP.readFile(tasksPath, "utf8")) as Array<{
      label: string;
    }>;
    expect(tasksWithMod.map((t) => t.label)).toEqual([
      "User task",
      "Agent Native: Ask assistant about selection",
    ]);
    const helperPath = NodePath.join(apps.profileDir("zed"), "bin", "an-zed-handoff.sh");
    expect(
      await NodeFSP.stat(helperPath).then(
        (s) => s.isFile(),
        () => false,
      ),
    ).toBe(true);

    // Turn both mods off: prior values restore, manual overrides stay, user tasks stay, helper removed.
    await apps.setMod("zed", "quiet-defaults", false);
    await apps.setMod("zed", "agent-tasks", false);
    expect(
      await NodeFSP.stat(helperPath).then(
        () => true,
        () => false,
      ),
    ).toBe(false);

    const revertedSettings = JSON.parse(await NodeFSP.readFile(settingsPath, "utf8")) as Record<
      string,
      unknown
    >;
    expect(revertedSettings.theme).toBe("One Dark");
    expect(revertedSettings.buffer_font_size).toBe(15);
    expect(revertedSettings.format_on_save).toBe("off");
    expect(revertedSettings.autosave).toBe("on_window_change");
    expect(revertedSettings.telemetry).toBeUndefined();

    const revertedTasks = JSON.parse(await NodeFSP.readFile(tasksPath, "utf8")) as Array<{
      label: string;
    }>;
    expect(revertedTasks.map((t) => t.label)).toEqual(["User task"]);
  });

  it("applies the Zed minimal-focus mod next to quiet-defaults and restores every key", async () => {
    const root = await makeTempDir();
    const apps = createNativeExternalApps(root, true, makeRunner("zed"));
    const configDir = NodePath.join(apps.profileDir("zed"), "config");
    const settingsPath = NodePath.join(configDir, "settings.json");
    await NodeFSP.mkdir(configDir, { recursive: true });
    const original = {
      theme: "One Dark",
      buffer_font_size: 13,
      tab_bar: { show: true },
      scrollbar: { show: "auto" },
    };
    await NodeFSP.writeFile(settingsPath, JSON.stringify(original, null, 2));

    const read = async () =>
      JSON.parse(await NodeFSP.readFile(settingsPath, "utf8")) as Record<string, unknown>;

    const after = await apps.setMod("zed", "minimal-focus", true);
    expect(after.enabledMods).toEqual(["minimal-focus"]);
    const applied = await read();
    expect(applied.theme).toBe("One Dark");
    expect(applied.tab_bar).toEqual({ show: false });
    expect(applied.scrollbar).toEqual({ show: "never" });
    expect(applied.buffer_font_size).toBe(15);
    expect(applied.cursor_blink).toBe(false);
    expect(applied.inlay_hints).toEqual({ enabled: false });
    expect(applied.toolbar).toMatchObject({ breadcrumbs: false, quick_actions: false });

    await apps.setMod("zed", "quiet-defaults", true);
    expect((await read()).minimap).toEqual({ show: "never" });
    expect((await read()).tab_bar).toEqual({ show: false });

    await apps.setMod("zed", "quiet-defaults", false);
    expect((await read()).minimap).toBeUndefined();
    expect((await read()).tab_bar).toEqual({ show: false });

    await apps.setMod("zed", "minimal-focus", false);
    expect(await read()).toEqual(original);
  });

  it("refuses to overwrite invalid Zed settings.json when toggling mods", async () => {
    const root = await makeTempDir();
    const apps = createNativeExternalApps(root, true, makeRunner("zed"));
    const configDir = NodePath.join(apps.profileDir("zed"), "config");
    const settingsPath = NodePath.join(configDir, "settings.json");
    await NodeFSP.mkdir(configDir, { recursive: true });
    await NodeFSP.writeFile(settingsPath, "{ broken json");

    await expect(apps.setMod("zed", "quiet-defaults", true)).rejects.toThrow(/invalid JSON/i);
    expect(await NodeFSP.readFile(settingsPath, "utf8")).toBe("{ broken json");
  });

  it("acquires a separate Ghostty and reopens only the process launched with its profile", async () => {
    const root = await makeTempDir();
    const personal = NodePath.join(await makeTempDir(), "Ghostty.app");
    await createFakeBundle(personal, "ghostty");
    const managed = NodePath.join(root, "ghostty", "Ghostty.app");
    const payload = Buffer.from("ghostty-dmg");
    const runner = makeRunner("ghostty");
    const spawn = vi.fn(runner.spawn);
    const prepare = vi.fn(async () => ({ file: "/helper", args: [] }));
    let wrongProfile = false;
    const execFile = vi.fn<NativeExternalRunner["execFile"]>(async (file, args) => {
      if (file === "/bin/ps") {
        if (wrongProfile)
          return { stdout: "S /Applications/Ghostty.app/Contents/MacOS/ghostty", stderr: "" };
        const [exe, flags] = spawn.mock.calls[0]!;
        return { stdout: "S " + [exe, ...flags].join(" "), stderr: "" };
      }
      return runner.execFile(file, args);
    });
    const apps = createNativeExternalApps(
      root,
      true,
      {
        ...runner,
        spawn,
        execFile,
        ghosttyTabs: { prepare, start: vi.fn(), stop: vi.fn() },
        systemSearchPaths: { ghostty: [personal] },
        fetchImpl: async () => new Response(payload),
      },
      {
        ...NATIVE_EXTERNAL_APP_MANIFESTS,
        ghostty: {
          ...NATIVE_EXTERNAL_APP_MANIFESTS.ghostty,
          sha256: NodeCrypto.createHash("sha256").update(payload).digest("hex"),
        },
      },
    );
    expect((await apps.status("ghostty")).installed).toBe(false);
    await expect(apps.setMod("ghostty", "toggle-tabs", true)).rejects.toThrow("Install Ghostty");
    expect(prepare).not.toHaveBeenCalled();
    expect(await apps.install("ghostty")).toMatchObject({
      source: "managed",
      appPath: managed,
      enabledMods: [],
    });
    await apps.launch("ghostty");
    await apps.launch("ghostty");
    expect(spawn).toHaveBeenCalledOnce();
    expect(spawn.mock.calls[0]![0]).toBe(NodePath.join(managed, "Contents/MacOS/ghostty"));
    expect(execFile.mock.calls.some(([file]) => file === "/usr/bin/open")).toBe(false);
    expect(
      execFile.mock.calls.some(
        ([file, args]) => file === "/usr/bin/osascript" && args.includes(String(process.pid)),
      ),
    ).toBe(true);
    const read = vi.fn(async () => "synthetic error");
    expect(await apps.ghosttySelection(read)).toBe("synthetic error");
    expect(read).toHaveBeenCalledWith(process.pid, managed);
    expect(
      await apps.ghosttySelection(async () => {
        wrongProfile = true;
        return "selection from a closed instance";
      }),
    ).toBe("");
    expect(await apps.ghosttySelection(read)).toBe("");
    expect(read).toHaveBeenCalledOnce();
    await apps.remove("ghostty");
    expect((await apps.status("ghostty")).installed).toBe(false);
    await NodeFSP.access(NodePath.join(personal, "Contents/MacOS/ghostty"));
  });

  it.each(["toggle-tabs", "natural-language-terminal", "fix-this-error"])(
    "defers Accessibility for %s until Open, then retries on the same Ghostty process",
    async (modId) => {
      const root = await makeTempDir();
      const app = NodePath.join(root, "ghostty", "Ghostty.app");
      await createFakeBundle(app, "ghostty");
      const runner = makeRunner("ghostty");
      const spawn = vi.fn(runner.spawn);
      const prepare = vi.fn(async () => ({ file: "/helper", args: [] }));
      const start = vi.fn(async () => {});
      const sync = vi.fn(async () => {});
      const shortcuts: NativeExternalRunner = {
        ...runner,
        spawn,
        ghosttyTabs: { prepare, start, stop: vi.fn() },
        ghosttyHud: { prepare, sync, stop: vi.fn() },
        execFile: async (file, args) => {
          if (file !== "/bin/ps") return runner.execFile(file, args);
          const [exe, flags] = spawn.mock.calls[0]!;
          return { stdout: "S " + [exe, ...flags].join(" "), stderr: "" };
        },
      };

      const apps = createNativeExternalApps(root, true, shortcuts);
      const saved = await apps.setMod("ghostty", modId, true);
      expect(saved).toMatchObject({ installed: true, running: false, enabledMods: [modId] });
      expect(prepare).not.toHaveBeenCalled();
      expect(spawn).not.toHaveBeenCalled();

      const reopened = createNativeExternalApps(root, true, shortcuts);
      prepare.mockRejectedValueOnce(new Error("Grant Accessibility access"));
      await expect(reopened.launch("ghostty")).rejects.toThrow("Accessibility");
      expect(start).not.toHaveBeenCalled();
      expect(sync).not.toHaveBeenCalled();
      expect(await reopened.status("ghostty")).toMatchObject({
        running: true,
        enabledMods: [modId],
      });

      await reopened.launch("ghostty");
      expect(spawn).toHaveBeenCalledOnce();
      expect(prepare).toHaveBeenCalledTimes(2);
      if (modId === "toggle-tabs") expect(start).toHaveBeenCalledWith(process.pid, app);
      else
        expect(sync).toHaveBeenCalledWith(
          process.pid,
          app,
          [modId],
          reopened.profileDir("ghostty"),
        );
    },
  );

  it("attaches Toggle tabs only to the isolated Ghostty process and detaches it on disable or removal", async () => {
    const root = await makeTempDir();
    const app = NodePath.join(root, "ghostty", "Ghostty.app");
    await createFakeBundle(app, "ghostty");
    const ghosttyTabs = {
      prepare: vi.fn(async () => ({ file: "/helper", args: [] })),
      start: vi.fn(async () => {}),
      stop: vi.fn(),
    };
    const runner = makeRunner("ghostty");
    let command = "";
    const apps = createNativeExternalApps(root, true, {
      ...runner,
      ghosttyTabs,
      spawn: (file, args) => {
        command = [file, ...args].join(" ");
        return { pid: process.pid };
      },
      execFile: async (file, args) =>
        file === "/bin/ps"
          ? { stdout: "S    " + command, stderr: "" }
          : runner.execFile(file, args),
    });
    await apps.launch("ghostty");
    expect(ghosttyTabs.start).not.toHaveBeenCalled();
    ghosttyTabs.prepare.mockRejectedValueOnce(new Error("Grant Accessibility access"));
    await expect(apps.setMod("ghostty", "toggle-tabs", true)).rejects.toThrow("Accessibility");
    expect((await apps.status("ghostty")).enabledMods).toEqual([]);
    await apps.setMod("ghostty", "toggle-tabs", true);
    expect(ghosttyTabs.start).toHaveBeenCalledWith(process.pid, app);
    await apps.setMod("ghostty", "toggle-tabs", false);
    expect(ghosttyTabs.stop).toHaveBeenCalledOnce();
    ghosttyTabs.prepare.mockClear();
    command = "unrelated-process " + apps.profileDir("ghostty");
    await apps.setMod("ghostty", "toggle-tabs", true);
    expect(ghosttyTabs.prepare).not.toHaveBeenCalled();
    expect(ghosttyTabs.start).toHaveBeenCalledTimes(1);
    await apps.launch("ghostty");
    expect(ghosttyTabs.start).toHaveBeenCalledTimes(2);
    await apps.remove("ghostty");
    expect(ghosttyTabs.stop).toHaveBeenCalledTimes(2);
  });

  it("attaches the floating Ghostty HUD helper only to the isolated process and detaches on disable or removal", async () => {
    const root = await makeTempDir();
    const app = NodePath.join(root, "ghostty", "Ghostty.app");
    await createFakeBundle(app, "ghostty");
    const ghosttyHud = {
      prepare: vi.fn(async () => ({ file: "/hud-helper", args: [] })),
      sync: vi.fn(async () => {}),
      stop: vi.fn(),
    };
    const runner = makeRunner("ghostty");
    let command = "";
    const apps = createNativeExternalApps(root, true, {
      ...runner,
      ghosttyHud,
      spawn: (file, args) => {
        command = [file, ...args].join(" ");
        return { pid: process.pid };
      },
      execFile: async (file, args) =>
        file === "/bin/ps"
          ? { stdout: "S    " + command, stderr: "" }
          : runner.execFile(file, args),
    });
    await apps.launch("ghostty");
    expect(ghosttyHud.sync).not.toHaveBeenCalled();
    ghosttyHud.prepare.mockRejectedValueOnce(new Error("Grant Accessibility access"));
    await expect(apps.setMod("ghostty", "natural-language-terminal", true)).rejects.toThrow(
      "Accessibility",
    );
    expect((await apps.status("ghostty")).enabledMods).toEqual([]);
    await apps.setMod("ghostty", "natural-language-terminal", true);
    expect(ghosttyHud.sync).toHaveBeenCalledWith(
      process.pid,
      app,
      ["natural-language-terminal"],
      apps.profileDir("ghostty"),
    );
    await apps.setMod("ghostty", "fix-this-error", true);
    expect(ghosttyHud.sync).toHaveBeenLastCalledWith(
      process.pid,
      app,
      ["natural-language-terminal", "fix-this-error"],
      apps.profileDir("ghostty"),
    );
    await apps.setMod("ghostty", "natural-language-terminal", false);
    expect(ghosttyHud.sync).toHaveBeenLastCalledWith(
      process.pid,
      app,
      ["fix-this-error"],
      apps.profileDir("ghostty"),
    );
    await apps.setMod("ghostty", "fix-this-error", false);
    expect(ghosttyHud.stop).toHaveBeenCalledOnce();
    await apps.remove("ghostty");
    expect(ghosttyHud.stop).toHaveBeenCalledTimes(2);
  });

  it("isolates Ghostty config with XDG marker + --config-default-files=false and reversible mod layers", async () => {
    const root = await makeTempDir();
    const managedApp = NodePath.join(root, "ghostty", "Ghostty.app");
    await createFakeBundle(managedApp, "ghostty", "1.4.0");

    const spawned: Array<{ file: string; args: readonly string[]; env: NodeJS.ProcessEnv }> = [];
    const apps = createNativeExternalApps(
      root,
      true,
      makeRunner("ghostty", {
        spawn: (file, args, env) => {
          spawned.push({ file, args, env });
          return { pid: process.pid };
        },
      }),
    );

    const profileDir = apps.profileDir("ghostty");
    const userConfig = NodePath.join(profileDir, "user.ghostty");
    const modsConfig = NodePath.join(profileDir, "mods.ghostty");
    const entryConfig = NodePath.join(profileDir, "config.ghostty");
    const xdgMarker = NodePath.join(profileDir, "xdg", "ghostty", "config.ghostty");

    await NodeFSP.mkdir(profileDir, { recursive: true });
    await NodeFSP.writeFile(userConfig, "font-size = 15\n");

    await apps.setMod("ghostty", "assistant-handoff", true);
    await apps.setMod("ghostty", "macos-comfort", true);
    await apps.setMod("ghostty", "natural-language-terminal", true);
    await apps.setMod("ghostty", "fix-this-error", true);
    await apps.launch("ghostty");

    expect(spawned).toHaveLength(1);
    expect(spawned[0]!.file).toBe(NodePath.join(managedApp, "Contents", "MacOS", "ghostty"));
    expect(spawned[0]!.args).toEqual([
      "--config-default-files=false",
      `--config-file=${entryConfig}`,
    ]);
    expect(spawned[0]!.env.XDG_CONFIG_HOME).toBe(NodePath.join(profileDir, "xdg"));
    expect(spawned[0]!.env.HOME).toBe(process.env.HOME);

    expect(await NodeFSP.readFile(xdgMarker, "utf8")).toContain("isolation marker");
    expect(await NodeFSP.readFile(entryConfig, "utf8")).toContain("config-file = ?mods.ghostty");
    expect(await NodeFSP.readFile(entryConfig, "utf8")).toContain("config-file = ?user.ghostty");
    const modsContent = await NodeFSP.readFile(modsConfig, "utf8");
    expect(modsContent).toContain("write_scrollback_file:copy");
    expect(modsContent).toContain("macos-option-as-alt = true");
    expect(modsContent).toContain("toggle_quick_terminal");
    // Floating HUD mods use per-PID native key interception with zero shell hooks or CSI keybinds.
    expect(modsContent).not.toMatch(/keybind\s*=\s*super\+(?:i|shift\+i|k|alt\+i)=/);
    expect(spawned[0]!.env.ZDOTDIR).toBeUndefined();
    expect(spawned[0]!.env.AGENT_NATIVE_GHOSTTY_AGENT_HELPER).toBeUndefined();
    const overrides = await NodeFSP.readFile(entryConfig, "utf8");
    expect(overrides.indexOf("?user.ghostty")).toBeGreaterThan(overrides.indexOf("?mods.ghostty"));
    const ghosttyHelper = NodePath.join(profileDir, "bin", "an-ghostty-handoff.sh");
    expect(
      await NodeFSP.stat(ghosttyHelper).then(
        (s) => s.isFile(),
        () => false,
      ),
    ).toBe(true);
    expect(await NodeFSP.readFile(userConfig, "utf8")).toBe("font-size = 15\n");

    // Disable all mods and remove Ghostty: managed app, mods and helper go; user.ghostty stays intact.
    await apps.remove("ghostty");
    expect(
      await NodeFSP.stat(managedApp).then(
        () => true,
        () => false,
      ),
    ).toBe(false);
    expect(
      await NodeFSP.stat(modsConfig).then(
        () => true,
        () => false,
      ),
    ).toBe(false);
    expect(
      await NodeFSP.stat(ghosttyHelper).then(
        () => true,
        () => false,
      ),
    ).toBe(false);
    expect(await NodeFSP.readFile(userConfig, "utf8")).toBe("font-size = 15\n");
  });

  it("snapshots editable profile files for prompt editing and rolls them back cleanly", async () => {
    const root = await makeTempDir();
    const apps = createNativeExternalApps(root, true, makeRunner("ghostty"));
    const userConfig = NodePath.join(apps.profileDir("ghostty"), "user.ghostty");
    await NodeFSP.mkdir(apps.profileDir("ghostty"), { recursive: true });
    await NodeFSP.writeFile(userConfig, "theme = dark\n");

    const session = await apps.prepareEdit("ghostty");
    expect(session.workspace).toBe(apps.profileDir("ghostty"));
    expect(session.prompt).toContain("user.ghostty");
    expect(session.status.canRollbackEdit).toBe(true);
    expect((await apps.status("ghostty")).hasProfileChanges).toBe(false);
    expect(session.status.profileEditId).toBeTruthy();
    await expect(apps.rollbackEdit("ghostty", "older-edit")).rejects.toThrow(/changed/);
    expect((await apps.status("ghostty")).canRollbackEdit).toBe(true);

    // Simulate agent prompt edit modifying user.ghostty
    await NodeFSP.writeFile(userConfig, "theme = catppuccin-mocha\nbackground-opacity = 0.92\n");

    expect((await apps.status("ghostty")).hasProfileChanges).toBe(true);
    const restored = await apps.rollbackEdit("ghostty", session.status.profileEditId);
    expect((await apps.status("ghostty")).hasProfileChanges).toBe(false);
    expect(restored.canRollbackEdit).toBe(false);
    const reopened = createNativeExternalApps(root, true, makeRunner("ghostty"));
    expect((await reopened.status("ghostty")).restoredEditId).toBe(session.status.profileEditId);
    expect(await NodeFSP.readFile(userConfig, "utf8")).toBe("theme = dark\n");
  });

  it("preserves JSONC comments and trailing commas inside strings when toggling Zed settings", async () => {
    const root = await makeTempDir();
    const apps = createNativeExternalApps(root, true, makeRunner("zed"));
    const configDir = NodePath.join(apps.profileDir("zed"), "config");
    const settingsPath = NodePath.join(configDir, "settings.json");
    await NodeFSP.mkdir(configDir, { recursive: true });
    await NodeFSP.writeFile(
      settingsPath,
      [
        "// Top profile comment",
        "{",
        "  // Keep this user comment",
        '  "theme": "One Dark", // inline theme note',
        '  "note": "literal comma before brace, }",',
        "  /* block comment */",
        '  "telemetry": {',
        "    // nested telemetry note",
        "  },",
        '  "format_on_save": "off",',
        "}",
        "",
      ].join("\n"),
    );

    await apps.setMod("zed", "quiet-defaults", true);
    const withMod = await NodeFSP.readFile(settingsPath, "utf8");
    expect(withMod).toContain("// Top profile comment");
    expect(withMod).toContain("// Keep this user comment");
    expect(withMod).toContain("// inline theme note");
    expect(withMod).toContain("/* block comment */");
    expect(withMod).toContain('"note": "literal comma before brace, }"');
    expect(withMod).toContain('"format_on_save": "on"');
    expect(withMod).toContain('"show": "never"');

    await apps.setMod("zed", "quiet-defaults", false);
    const reverted = await NodeFSP.readFile(settingsPath, "utf8");
    expect(reverted).toContain("// Top profile comment");
    expect(reverted).toContain("// Keep this user comment");
    expect(reverted).toContain("// inline theme note");
    expect(reverted).toContain("/* block comment */");
    expect(reverted).toContain("// nested telemetry note");
    expect(reverted).toContain('"note": "literal comma before brace, }"');
    expect(reverted).toContain('"format_on_save": "off"');
    expect(reverted).not.toContain('"diagnostics"');
    expect(reverted).not.toContain('"minimap"');
  });

  it("preserves non-record parents, empty tabs object, comments and unrelated settings on round trip", async () => {
    const root = await makeTempDir();
    const apps = createNativeExternalApps(root, true, makeRunner("zed"));
    const configDir = NodePath.join(apps.profileDir("zed"), "config");
    const settingsPath = NodePath.join(configDir, "settings.json");
    await NodeFSP.mkdir(configDir, { recursive: true });
    await NodeFSP.writeFile(
      settingsPath,
      [
        "// Keep settings header",
        "{",
        '  "theme": "One Dark",',
        '  "buffer_font_size": 15,',
        '  "minimap": false,',
        '  "telemetry": null,',
        '  "tabs": {}',
        "}",
        "",
      ].join("\n"),
    );

    await apps.setMod("zed", "quiet-defaults", true);
    const enabledParsed = JSON.parse(
      await NodeFSP.readFile(settingsPath, "utf8").then((raw) => raw.replace(/^\/\/.*$/gm, "")),
    ) as Record<string, unknown>;
    expect(enabledParsed.minimap).toEqual({ show: "never" });
    expect(enabledParsed.telemetry).toEqual({ diagnostics: false, metrics: false });
    expect(enabledParsed.tabs).toEqual({ git_status: true, file_icons: true });

    await apps.setMod("zed", "quiet-defaults", false);
    const revertedRaw = await NodeFSP.readFile(settingsPath, "utf8");
    expect(revertedRaw).toContain("// Keep settings header");
    const revertedParsed = JSON.parse(revertedRaw.replace(/^\/\/.*$/gm, "")) as Record<
      string,
      unknown
    >;
    expect(revertedParsed).toEqual({
      theme: "One Dark",
      buffer_font_size: 15,
      minimap: false,
      telemetry: null,
      tabs: {},
    });
  });

  it("preserves tasks.json comments, skips unchanged writes, and keeps comments+[] across toggles", async () => {
    const root = await makeTempDir();
    const apps = createNativeExternalApps(root, true, makeRunner("zed"));
    const configDir = NodePath.join(apps.profileDir("zed"), "config");
    const tasksPath = NodePath.join(configDir, "tasks.json");
    await NodeFSP.mkdir(configDir, { recursive: true });
    const emptyCommentedTasks = [
      "// Top tasks comment",
      "[",
      "  // Keep empty array comment",
      "]",
      "",
    ].join("\n");
    await NodeFSP.writeFile(tasksPath, emptyCommentedTasks);

    // Toggling quiet-defaults or calling prepareEdit must not strip or delete commented tasks.json.
    await apps.setMod("zed", "quiet-defaults", true);
    expect(await NodeFSP.readFile(tasksPath, "utf8")).toBe(emptyCommentedTasks);
    await apps.prepareEdit("zed");
    expect(await NodeFSP.readFile(tasksPath, "utf8")).toBe(emptyCommentedTasks);

    // Enabling and disabling agent-tasks must preserve comments and not delete commented [].
    await apps.setMod("zed", "agent-tasks", true);
    const withTasksRaw = await NodeFSP.readFile(tasksPath, "utf8");
    expect(withTasksRaw).toContain("// Top tasks comment");
    expect(withTasksRaw).toContain("// Keep empty array comment");
    expect(withTasksRaw).toContain("Agent Native: Ask assistant about selection");

    // prepareEdit while agent-tasks is already enabled skips rewriting unchanged tasks.json.
    await apps.prepareEdit("zed");
    expect(await NodeFSP.readFile(tasksPath, "utf8")).toBe(withTasksRaw);

    await apps.setMod("zed", "agent-tasks", false);
    const afterOffRaw = await NodeFSP.readFile(tasksPath, "utf8");
    expect(afterOffRaw).toContain("// Top tasks comment");
    expect(afterOffRaw).toContain("// Keep empty array comment");
    expect(afterOffRaw).not.toContain("Agent Native:");

    // User task with inline comment also survives agent-tasks ON -> OFF round trip.
    const userTaskCommented = [
      "// User tasks header",
      "[",
      "  // Run local checks",
      "  {",
      '    "label": "Local check",',
      '    "command": "echo",',
      '    "args": ["ok"]',
      "  }, // inline note",
      "]",
      "",
    ].join("\n");
    await NodeFSP.writeFile(tasksPath, userTaskCommented);
    await apps.setMod("zed", "agent-tasks", true);
    await apps.setMod("zed", "agent-tasks", false);
    const roundTripped = await NodeFSP.readFile(tasksPath, "utf8");
    expect(roundTripped).toContain("// User tasks header");
    expect(roundTripped).toContain("// Run local checks");
    expect(roundTripped).toContain("// inline note");
    expect(roundTripped).toContain('"label": "Local check"');
    expect(roundTripped).not.toContain("Agent Native:");
  });

  it("preserves preexisting empty tasks.json [] and user-edited tasks across toggles and syncs", async () => {
    const root = await makeTempDir();
    const apps = createNativeExternalApps(root, true, makeRunner("zed"));
    const configDir = NodePath.join(apps.profileDir("zed"), "config");
    const tasksPath = NodePath.join(configDir, "tasks.json");
    const helperPath = NodePath.join(apps.profileDir("zed"), "bin", "an-zed-handoff.sh");
    await NodeFSP.mkdir(configDir, { recursive: true });
    await NodeFSP.writeFile(tasksPath, "[]\n");

    await apps.setMod("zed", "agent-tasks", true);
    await apps.setMod("zed", "agent-tasks", false);
    // Preexisting [] must be preserved rather than deleted when agent-tasks turns off.
    expect(
      await NodeFSP.stat(tasksPath).then(
        (s) => s.isFile(),
        () => false,
      ),
    ).toBe(true);
    expect(JSON.parse(await NodeFSP.readFile(tasksPath, "utf8"))).toEqual([]);
    expect(
      await NodeFSP.stat(helperPath).then(
        () => true,
        () => false,
      ),
    ).toBe(false);

    // Editing a managed task or adding a custom Agent Native task must not be overwritten or deleted.
    await apps.setMod("zed", "agent-tasks", true);
    const parsedTasks = JSON.parse(await NodeFSP.readFile(tasksPath, "utf8")) as Array<
      Record<string, unknown>
    >;
    const selectionTask = parsedTasks.find((t) =>
      String(t.label).includes("Ask assistant about selection"),
    )!;
    selectionTask.reveal = "silent";
    parsedTasks.push({
      label: "Agent Native: Custom workflow",
      command: "echo",
      args: ["custom"],
    });
    await NodeFSP.writeFile(tasksPath, `${JSON.stringify(parsedTasks, null, 2)}\n`);

    await apps.prepareEdit("zed");
    await apps.setMod("zed", "quiet-defaults", true);
    const afterSync = JSON.parse(await NodeFSP.readFile(tasksPath, "utf8")) as Array<
      Record<string, unknown>
    >;
    expect(
      afterSync.find((t) => String(t.label).includes("Ask assistant about selection"))?.reveal,
    ).toBe("silent");
    expect(afterSync.some((t) => t.label === "Agent Native: Custom workflow")).toBe(true);

    // Turning agent-tasks off removes only unmodified managed tasks and preserves user changes + helper.
    await apps.setMod("zed", "agent-tasks", false);
    const afterOff = JSON.parse(await NodeFSP.readFile(tasksPath, "utf8")) as Array<
      Record<string, unknown>
    >;
    expect(afterOff.map((t) => t.label)).toEqual([
      "Agent Native: Ask assistant about selection",
      "Agent Native: Custom workflow",
    ]);
    expect(afterOff[0]!.reveal).toBe("silent");
    expect(
      await NodeFSP.stat(helperPath).then(
        (s) => s.isFile(),
        () => false,
      ),
    ).toBe(true);
  });

  it("validates JSONC snapshots before prepareEdit and rollbackEdit and keeps backup until restore succeeds", async () => {
    const root = await makeTempDir();
    const apps = createNativeExternalApps(root, true, makeRunner("zed"));
    const configDir = NodePath.join(apps.profileDir("zed"), "config");
    const settingsPath = NodePath.join(configDir, "settings.json");
    const backupDir = NodePath.join(root, "zed", "edit-backup");
    await NodeFSP.mkdir(configDir, { recursive: true });

    // prepareEdit with quiet-defaults off must still reject invalid settings.json without creating a backup.
    await NodeFSP.writeFile(settingsPath, "{ broken json");
    await expect(apps.prepareEdit("zed")).rejects.toThrow(/invalid JSON/i);
    expect(
      await NodeFSP.stat(backupDir).then(
        () => true,
        () => false,
      ),
    ).toBe(false);
    expect((await apps.status("zed")).canRollbackEdit).toBe(false);

    // Repair settings, create valid snapshot, enable quiet-defaults, then corrupt backup snapshot:
    // rollbackEdit must reject before mutating live settings.json and must keep backup intact.
    await NodeFSP.writeFile(settingsPath, '{"theme": "One Dark"}\n');
    await apps.prepareEdit("zed");
    await apps.setMod("zed", "quiet-defaults", true);
    const liveWithMod = await NodeFSP.readFile(settingsPath, "utf8");

    await NodeFSP.writeFile(NodePath.join(backupDir, "settings.json"), "{ corrupted backup");
    await expect(apps.rollbackEdit("zed")).rejects.toThrow(/invalid JSON/i);
    expect(await NodeFSP.readFile(settingsPath, "utf8")).toBe(liveWithMod);
    expect(
      await NodeFSP.stat(NodePath.join(backupDir, "manifest.json")).then(
        (s) => s.isFile(),
        () => false,
      ),
    ).toBe(true);
  });

  it("rejects duplicate JSONC object keys (including escaped equivalents) and keeps pre-rollback live files and backup usable on failed sync", async () => {
    const root = await makeTempDir();
    const apps = createNativeExternalApps(root, true, makeRunner("zed"));
    const configDir = NodePath.join(apps.profileDir("zed"), "config");
    const settingsPath = NodePath.join(configDir, "settings.json");
    const backupDir = NodePath.join(root, "zed", "edit-backup");
    await NodeFSP.mkdir(configDir, { recursive: true });

    // Duplicate keys (including unicode escape equivalent) rejected before prepareEdit and setMod.
    await NodeFSP.writeFile(
      settingsPath,
      '{\n  "autosave": "off",\n  "auto\\u0073ave": "after_delay"\n}\n',
    );
    await expect(apps.prepareEdit("zed")).rejects.toThrow(/duplicate key/i);
    await expect(apps.setMod("zed", "quiet-defaults", true)).rejects.toThrow(/duplicate key/i);

    // Duplicate keys inside backup snapshot rejected before rollback mutates live settings.json.
    await NodeFSP.writeFile(settingsPath, '{"theme": "One Dark"}\n');
    await apps.prepareEdit("zed");
    await apps.setMod("zed", "quiet-defaults", true);
    const liveBeforeRollback = await NodeFSP.readFile(settingsPath, "utf8");
    await NodeFSP.writeFile(
      NodePath.join(backupDir, "settings.json"),
      '{\n  "autosave": "off",\n  "autosave": "after_delay"\n}\n',
    );
    await expect(apps.rollbackEdit("zed")).rejects.toThrow(/duplicate key/i);
    expect(await NodeFSP.readFile(settingsPath, "utf8")).toBe(liveBeforeRollback);
    expect((await apps.status("zed")).canRollbackEdit).toBe(true);

    // A syncProfile failure mid-rollback must restore pre-rollback live files + themes and leave backup usable for retry.
    const txRoot = await makeTempDir();
    let failSyncOnce = false;
    const txManifests = {
      ...NATIVE_EXTERNAL_APP_MANIFESTS,
      zed: {
        ...NATIVE_EXTERNAL_APP_MANIFESTS.zed,
        syncProfile: async (
          profileDir: string,
          enabledMods: ReadonlySet<string>,
          state: Parameters<typeof NATIVE_EXTERNAL_APP_MANIFESTS.zed.syncProfile>[2],
        ) => {
          if (failSyncOnce) {
            failSyncOnce = false;
            throw new Error("simulated post-restore sync failure");
          }
          return NATIVE_EXTERNAL_APP_MANIFESTS.zed.syncProfile(profileDir, enabledMods, state);
        },
      },
    };
    const txApps = createNativeExternalApps(txRoot, true, makeRunner("zed"), txManifests);
    const txConfig = NodePath.join(txApps.profileDir("zed"), "config");
    const txSettings = NodePath.join(txConfig, "settings.json");
    const txThemes = NodePath.join(txConfig, "themes");
    await NodeFSP.mkdir(txThemes, { recursive: true });
    await NodeFSP.writeFile(txSettings, '{"theme": "Original"}\n');
    await NodeFSP.writeFile(NodePath.join(txThemes, "t.json"), '{"name": "Original"}\n');

    await txApps.prepareEdit("zed");
    await NodeFSP.writeFile(txSettings, '{"theme": "Newer Live"}\n');
    await NodeFSP.writeFile(NodePath.join(txThemes, "t.json"), '{"name": "Newer Live"}\n');

    failSyncOnce = true;
    await expect(txApps.rollbackEdit("zed")).rejects.toThrow(/simulated post-restore sync failure/);
    // Pre-rollback live files and themes remain intact AND backup stays usable.
    expect(await NodeFSP.readFile(txSettings, "utf8")).toBe('{"theme": "Newer Live"}\n');
    expect(await NodeFSP.readFile(NodePath.join(txThemes, "t.json"), "utf8")).toBe(
      '{"name": "Newer Live"}\n',
    );
    expect((await txApps.status("zed")).canRollbackEdit).toBe(true);

    // Retrying rollbackEdit succeeds cleanly.
    const retried = await txApps.rollbackEdit("zed");
    expect(retried.canRollbackEdit).toBe(false);
    expect(await NodeFSP.readFile(txSettings, "utf8")).toBe('{"theme": "Original"}\n');
    expect(await NodeFSP.readFile(NodePath.join(txThemes, "t.json"), "utf8")).toBe(
      '{"name": "Original"}\n',
    );
  });

  it("accepts comment-only settings/tasks/keymap as empty without losing comments", async () => {
    const root = await makeTempDir();
    const apps = createNativeExternalApps(root, true, makeRunner("zed"));
    const configDir = NodePath.join(apps.profileDir("zed"), "config");
    const settingsPath = NodePath.join(configDir, "settings.json");
    const tasksPath = NodePath.join(configDir, "tasks.json");
    const keymapPath = NodePath.join(configDir, "keymap.json");
    await NodeFSP.mkdir(configDir, { recursive: true });

    await NodeFSP.writeFile(settingsPath, "// Settings note\n/* block */\n");
    await NodeFSP.writeFile(tasksPath, "// Tasks note\n");
    await NodeFSP.writeFile(keymapPath, "// Keymap note\n");

    await apps.prepareEdit("zed");
    expect(await NodeFSP.readFile(settingsPath, "utf8")).toBe("// Settings note\n/* block */\n");
    expect(await NodeFSP.readFile(tasksPath, "utf8")).toBe("// Tasks note\n");
    expect(await NodeFSP.readFile(keymapPath, "utf8")).toBe("// Keymap note\n");

    await apps.setMod("zed", "quiet-defaults", true);
    await apps.setMod("zed", "agent-tasks", true);
    expect(await NodeFSP.readFile(settingsPath, "utf8")).toContain("// Settings note");
    expect(await NodeFSP.readFile(settingsPath, "utf8")).toContain("/* block */");
    expect(await NodeFSP.readFile(tasksPath, "utf8")).toContain("// Tasks note");

    await apps.setMod("zed", "quiet-defaults", false);
    await apps.setMod("zed", "agent-tasks", false);
    expect(await NodeFSP.readFile(settingsPath, "utf8")).toContain("// Settings note");
    expect(await NodeFSP.readFile(tasksPath, "utf8")).toContain("// Tasks note");
    expect(await NodeFSP.readFile(keymapPath, "utf8")).toBe("// Keymap note\n");

    // Unterminated block comments are still rejected as invalid JSON.
    await NodeFSP.writeFile(settingsPath, "/* unterminated comment");
    await expect(apps.prepareEdit("zed")).rejects.toThrow(/invalid JSON/i);
  });

  it("retires the old Zed tasks on upgrade and respects deleting the selection task", async () => {
    const root = await makeTempDir();
    const apps = createNativeExternalApps(root, true, makeRunner("zed"));
    await apps.setMod("zed", "agent-tasks", true);
    const tasks = NodePath.join(apps.profileDir("zed"), "config", "tasks.json");
    const statePath = NodePath.join(root, "zed", "state.json");
    const state = JSON.parse(await NodeFSP.readFile(statePath, "utf8"));
    const git = { label: "Agent Native: Git status", command: "git", args: ["status", "-sb"] };
    const file = { label: "Agent Native: Ask assistant about file", command: "/bin/sh" };
    const custom = { label: "Git status", command: "git" };
    state.managedTasks[git.label] = git;
    state.managedTasks[file.label] = file;
    await NodeFSP.writeFile(statePath, JSON.stringify(state));
    await NodeFSP.writeFile(tasks, JSON.stringify([git, file, custom]));
    await apps.prepareEdit("zed");
    expect(JSON.parse(await NodeFSP.readFile(tasks, "utf8"))).toEqual([custom]);
    await apps.setMod("zed", "agent-tasks", false);
    await apps.setMod("zed", "agent-tasks", true);
    expect(JSON.parse(await NodeFSP.readFile(tasks, "utf8"))).toEqual([
      custom,
      expect.objectContaining({ label: "Agent Native: Ask assistant about selection" }),
    ]);
  });

  it("retains the edited selection task and helper across toggles in double-quoted profile paths", async () => {
    const outer = await makeTempDir();
    const quotedRoot = NodePath.join(outer, 'Profile "Quoted" Dir');
    const apps = createNativeExternalApps(quotedRoot, true, makeRunner("zed"));
    const configDir = NodePath.join(apps.profileDir("zed"), "config");
    const tasksPath = NodePath.join(configDir, "tasks.json");
    const helperPath = NodePath.join(apps.profileDir("zed"), "bin", "an-zed-handoff.sh");

    await apps.setMod("zed", "agent-tasks", true);
    const initialTasks = JSON.parse(await NodeFSP.readFile(tasksPath, "utf8")) as Array<
      Record<string, unknown>
    >;
    // Edit the selection task.
    const modifiedTasks = initialTasks.map((t) =>
      String(t.label).includes("Ask assistant about selection") ? { ...t, reveal: "silent" } : t,
    );
    await NodeFSP.writeFile(tasksPath, `${JSON.stringify(modifiedTasks, null, 2)}\n`);

    await apps.setMod("zed", "quiet-defaults", true);
    await apps.setMod("zed", "quiet-defaults", false);
    await apps.prepareEdit("zed");
    const afterUnrelated = JSON.parse(await NodeFSP.readFile(tasksPath, "utf8")) as Array<
      Record<string, unknown>
    >;
    expect(afterUnrelated.some((t) => String(t.label).includes("Git status"))).toBe(false);

    // Disabling agent-tasks keeps edited selection task AND keeps helper even with double quotes in profile path.
    await apps.setMod("zed", "agent-tasks", false);
    const afterDisable = JSON.parse(await NodeFSP.readFile(tasksPath, "utf8")) as Array<
      Record<string, unknown>
    >;
    expect(afterDisable.map((t) => t.label)).toEqual([
      "Agent Native: Ask assistant about selection",
    ]);
    expect(
      await NodeFSP.stat(helperPath).then(
        (s) => s.isFile(),
        () => false,
      ),
    ).toBe(true);

    await apps.setMod("zed", "agent-tasks", true);
    const afterReenable = JSON.parse(await NodeFSP.readFile(tasksPath, "utf8")) as Array<
      Record<string, unknown>
    >;
    expect(afterReenable).toHaveLength(1);
    expect(
      afterReenable.find((t) => String(t.label).includes("Ask assistant about selection"))?.reveal,
    ).toBe("silent");
  });

  it("prevents partial task writes on invalid settings.json and makes remove cleanup recoverable and honest", async () => {
    const root = await makeTempDir();
    const apps = createNativeExternalApps(root, true, makeRunner("zed"));
    const configDir = NodePath.join(apps.profileDir("zed"), "config");
    const settingsPath = NodePath.join(configDir, "settings.json");
    const tasksPath = NodePath.join(configDir, "tasks.json");
    const helperPath = NodePath.join(apps.profileDir("zed"), "bin", "an-zed-handoff.sh");

    await NodeFSP.mkdir(configDir, { recursive: true });
    await NodeFSP.writeFile(
      settingsPath,
      '{ "theme": "One Dark", "format_on_save": "off", "minimap": false }\n',
    );
    await apps.setMod("zed", "quiet-defaults", true);
    await apps.setMod("zed", "agent-tasks", true);

    // Corrupt settings.json: toggling agent-tasks off must not partially mutate tasks.json or helper.
    await NodeFSP.writeFile(settingsPath, "{ invalid json");
    await expect(apps.setMod("zed", "agent-tasks", false)).rejects.toThrow(/invalid JSON/i);
    expect(await NodeFSP.readFile(tasksPath, "utf8")).toContain("Agent Native:");
    expect(
      await NodeFSP.stat(helperPath).then(
        (s) => s.isFile(),
        () => false,
      ),
    ).toBe(true);

    // remove() must clean up tasks + helper independently, keep recoverable state, and reject honestly.
    await expect(apps.remove("zed")).rejects.toThrow(/could not revert all isolated profile mods/i);
    expect(
      await NodeFSP.stat(tasksPath).then(
        () => true,
        () => false,
      ),
    ).toBe(false);
    expect(
      await NodeFSP.stat(helperPath).then(
        () => true,
        () => false,
      ),
    ).toBe(false);
    const stateRaw = JSON.parse(
      await NodeFSP.readFile(NodePath.join(root, "zed", "state.json"), "utf8"),
    ) as {
      enabledMods?: string[];
      managedKeys?: Record<string, unknown>;
      managedParents?: Record<string, unknown>;
    };
    expect(stateRaw.enabledMods).toEqual(["quiet-defaults"]);
    expect(stateRaw.managedKeys?.format_on_save).toBeDefined();
    expect(stateRaw.managedParents?.minimap).toBeDefined();

    // Once the user repairs settings.json, a subsequent remove cleanly reverts managedKeys + managedParents.
    await NodeFSP.writeFile(
      settingsPath,
      JSON.stringify({
        theme: "One Dark",
        format_on_save: "on",
        autosave: "on_focus_change",
        telemetry: { diagnostics: false, metrics: false },
        minimap: { show: "never" },
        tabs: { git_status: true, file_icons: true },
      }),
    );
    await apps.remove("zed");
    const repaired = JSON.parse(await NodeFSP.readFile(settingsPath, "utf8")) as Record<
      string,
      unknown
    >;
    expect(repaired.format_on_save).toBe("off");
    expect(repaired.minimap).toBe(false);
    expect(repaired.telemetry).toBeUndefined();
    expect(
      await NodeFSP.stat(NodePath.join(root, "zed", "state.json")).then(
        () => true,
        () => false,
      ),
    ).toBe(false);
  });

  it("snapshots and safely restores Zed themes while rejecting symlink or non-directory roots", async () => {
    const root = await makeTempDir();
    const apps = createNativeExternalApps(root, true, makeRunner("zed"));
    const configDir = NodePath.join(apps.profileDir("zed"), "config");
    const themesDir = NodePath.join(configDir, "themes");
    await NodeFSP.mkdir(themesDir, { recursive: true });
    await NodeFSP.writeFile(NodePath.join(themesDir, "custom.json"), '{"name":"Original"}\n');

    await apps.prepareEdit("zed");
    await NodeFSP.writeFile(NodePath.join(themesDir, "custom.json"), '{"name":"Edited"}\n');
    await NodeFSP.writeFile(NodePath.join(themesDir, "extra.json"), '{"name":"Extra"}\n');

    await apps.rollbackEdit("zed");
    expect(await NodeFSP.readFile(NodePath.join(themesDir, "custom.json"), "utf8")).toBe(
      '{"name":"Original"}\n',
    );
    expect(
      await NodeFSP.stat(NodePath.join(themesDir, "extra.json")).then(
        () => true,
        () => false,
      ),
    ).toBe(false);

    // Reject symlinked themes root on prepareEdit.
    const outsideDir = await makeTempDir();
    await NodeFSP.rm(themesDir, { recursive: true, force: true });
    await NodeFSP.symlink(outsideDir, themesDir);
    await expect(apps.prepareEdit("zed")).rejects.toThrow(/real directory/i);

    // Reject regular file at themes root on prepareEdit.
    await NodeFSP.rm(themesDir, { force: true });
    await NodeFSP.writeFile(themesDir, "not a directory\n");
    await expect(apps.prepareEdit("zed")).rejects.toThrow(/real directory/i);

    // Preserve live files and themes if backup directory is missing or symlinked before rollback.
    await NodeFSP.rm(themesDir, { force: true });
    await NodeFSP.mkdir(themesDir, { recursive: true });
    await NodeFSP.writeFile(NodePath.join(themesDir, "keep.json"), '{"name":"Keep"}\n');
    const settingsPath = NodePath.join(configDir, "settings.json");
    await NodeFSP.writeFile(settingsPath, '{"theme":"Original"}\n');
    await apps.prepareEdit("zed");
    await NodeFSP.writeFile(settingsPath, '{"theme":"Current"}\n');
    await NodeFSP.writeFile(NodePath.join(themesDir, "keep.json"), '{"name":"Current"}\n');
    const backupThemes = NodePath.join(root, "zed", "edit-backup", "themes");
    await NodeFSP.rm(backupThemes, { recursive: true, force: true });
    await NodeFSP.symlink(outsideDir, backupThemes);
    await expect(apps.rollbackEdit("zed")).rejects.toThrow(/real directory/i);
    expect(await NodeFSP.readFile(settingsPath, "utf8")).toBe('{"theme":"Current"}\n');
    expect(await NodeFSP.readFile(NodePath.join(themesDir, "keep.json"), "utf8")).toBe(
      '{"name":"Current"}\n',
    );

    await NodeFSP.rm(backupThemes, { force: true });
    await expect(apps.rollbackEdit("zed")).rejects.toThrow(/backup is missing/i);
    expect(await NodeFSP.readFile(settingsPath, "utf8")).toBe('{"theme":"Current"}\n');
    expect(await NodeFSP.readFile(NodePath.join(themesDir, "keep.json"), "utf8")).toBe(
      '{"name":"Current"}\n',
    );
    // Preserve invalid live themes file on rollbackEdit without destructive replacement.
    await NodeFSP.rm(themesDir, { recursive: true, force: true });
    await NodeFSP.mkdir(themesDir, { recursive: true });
    await NodeFSP.writeFile(NodePath.join(themesDir, "orig.json"), '{"name":"Orig"}\n');
    await apps.prepareEdit("zed");
    await NodeFSP.rm(themesDir, { recursive: true, force: true });
    await NodeFSP.writeFile(themesDir, "user-created-file\n");
    await expect(apps.rollbackEdit("zed")).rejects.toThrow(/real directory/i);
    expect(await NodeFSP.readFile(themesDir, "utf8")).toBe("user-created-file\n");

    // Non-ENOENT lstat failure (ENOTDIR when config dir is replaced with a file) must fail rather than treat themes as missing.
    await NodeFSP.rm(configDir, { recursive: true, force: true });
    await NodeFSP.writeFile(configDir, "not-a-dir\n");
    await expect(apps.rollbackEdit("zed")).rejects.toThrow(/Could not inspect Zed themes/i);
    expect(await NodeFSP.readFile(configDir, "utf8")).toBe("not-a-dir\n");
  });

  it("executes Zed and Ghostty handoff helpers with spaces, quotes, metacharacters, minimal PATH, slow pipe, long tail and dash notes", async () => {
    const outer = await makeTempDir();
    // Include Application Support spaces, single/double quotes and shell metacharacters.
    const trickyRoot = NodePath.join(outer, `Application Support/O'Brien "dev" $HOME \`id\``);
    const apps = createNativeExternalApps(trickyRoot, true, makeRunner("zed"));
    await apps.setMod("zed", "agent-tasks", true);
    await apps.setMod("ghostty", "assistant-handoff", true);

    // 1. Verify Zed task commands invoke /bin/sh with helper path as an argument (handles spaces safely) and execute under minimal PATH.
    const tasksPath = NodePath.join(apps.profileDir("zed"), "config", "tasks.json");
    const tasks = JSON.parse(await NodeFSP.readFile(tasksPath, "utf8")) as Array<{
      label: string;
      command: string;
      args: string[];
    }>;
    const selectionTask = tasks.find((t) => t.label.includes("selection"))!;
    expect(selectionTask.command).toBe("/bin/sh");
    expect(selectionTask.args[0]).toBe(
      NodePath.join(apps.profileDir("zed"), "bin", "an-zed-handoff.sh"),
    );

    const minimalEnv: NodeJS.ProcessEnv = {
      PATH: "/usr/bin:/bin",
      ZED_FILE: "src/app.ts",
      ZED_ROW: "42",
      ZED_WORKTREE_ROOT: trickyRoot,
      ZED_SELECTED_TEXT: "const x = 1;",
    };
    await expect(
      execFileAsync(selectionTask.command, selectionTask.args, {
        env: { ...minimalEnv, ZED_SELECTED_TEXT: "" },
      }),
    ).rejects.toThrow(/Select code/);
    await execFileAsync(selectionTask.command, selectionTask.args, { env: minimalEnv });
    const zedRequestsPath = NodePath.join(apps.profileDir("zed"), "assistant-requests.jsonl");
    const zedRecord = JSON.parse(
      (await NodeFSP.readFile(zedRequestsPath, "utf8")).trim(),
    ) as Record<string, string>;
    expect(zedRecord.app).toBe("zed");
    expect(zedRecord.kind).toBe("selection");
    expect(zedRecord.file).toBe("src/app.ts");
    expect(zedRecord.selection).toBe("const x = 1;");

    // 2. Execute Ghostty helper with slow piped input, >16000 chars (must keep latest 16000), dash-leading note and minimal PATH.
    const ghosttyHelper = NodePath.join(apps.profileDir("ghostty"), "bin", "an-ghostty-handoff.sh");
    const runGhosttyHelper = (note: string, chunks: readonly string[], delayMs = 0) =>
      new Promise<{ stdout: string; stderr: string; code: number | null }>((resolve, reject) => {
        const child = NodeChildProcess.spawn("/bin/sh", [ghosttyHelper, note], {
          env: { PATH: "/usr/bin:/bin" },
          stdio: ["pipe", "pipe", "pipe"],
        });
        let stdout = "";
        let stderr = "";
        child.stdout.on("data", (d: Buffer) => {
          stdout += d.toString("utf8");
        });
        child.stderr.on("data", (d: Buffer) => {
          stderr += d.toString("utf8");
        });
        child.on("error", reject);
        child.on("close", (code) => resolve({ stdout, stderr, code }));

        void (async () => {
          for (const chunk of chunks) {
            // oxlint-disable-next-line t3code/no-real-time-wait-in-tests -- Subprocess slow-pipe regression requires real gaps between stdin chunks to expose EAGAIN.
            if (delayMs > 0) await new Promise((r) => setTimeout(r, delayMs));
            child.stdin.write(chunk);
          }
          // oxlint-disable-next-line t3code/no-real-time-wait-in-tests -- Subprocess slow-pipe regression requires a real pause before closing stdin.
          if (delayMs > 0) await new Promise((r) => setTimeout(r, delayMs));
          child.stdin.end();
        })();
      });

    // Empty stdin + dash-leading note (-e must not be parsed as a Node flag)
    const emptyRes = await runGhosttyHelper("-e", []);
    expect(emptyRes.code).toBe(0);

    // Slow multi-chunk pipe + >16000 chars: must avoid EAGAIN and keep the latest 16000 chars
    const oldPrefix = "OLD_".repeat(3000); // 12,000 chars
    const middle = "MID_".repeat(2000); // 8,000 chars
    const tailMarker = "LATEST_TAIL_";
    const latestSuffix = `${tailMarker}${"Z".repeat(16000 - tailMarker.length)}`;
    const slowRes = await runGhosttyHelper("--version", [oldPrefix, middle, latestSuffix], 30);
    expect(slowRes.code).toBe(0);

    const ghosttyRequestsPath = NodePath.join(
      apps.profileDir("ghostty"),
      "assistant-requests.jsonl",
    );
    const lines = (await NodeFSP.readFile(ghosttyRequestsPath, "utf8"))
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line) as { app: string; note: string; excerpt: string });
    expect(lines).toHaveLength(2);
    expect(lines[0]!.note).toBe("-e");
    expect(lines[0]!.excerpt).toBe("");
    expect(lines[1]!.note).toBe("--version");
    expect(lines[1]!.excerpt.length).toBe(16000);
    expect(lines[1]!.excerpt).toBe(latestSuffix);
  });

  it("pins verified HTTPS Mac artifacts, checksums, signing identities, Zen-first order and clean sibling layout workspace for Zen and Brave", () => {
    expect(NATIVE_BROWSER_APP_IDS).toEqual(["zen", "brave"]);
    expect(isNativeExternalAppId("zen")).toBe(true);
    expect(isNativeExternalAppId("brave")).toBe(true);
    expect(supportsLocalWebExtensionLaunch("brave")).toBe(true);
    expect(supportsLocalWebExtensionLaunch("zen")).toBe(false);
    expect(supportsLocalWebExtensionLaunch("zed")).toBe(false);
    expect(supportsLocalWebExtensionLaunch("ghostty")).toBe(false);

    const zen = NATIVE_EXTERNAL_APP_MANIFESTS.zen;
    expect(zen.version).toBe("1.26b");
    expect(zen.bundleId).toBe("app.zen-browser.zen");
    expect(zen.teamId).toBe("9V5K9TP787");
    expect(zen.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(zen.urls[0]).toBe(
      "https://github.com/zen-browser/desktop/releases/download/1.26b/zen.macos-universal.dmg",
    );
    expect(zen.mods.map((m) => m.id)).toEqual([
      "agent-split-view",
      "ask-my-tabs",
      "website-redesign",
      "tab-cleanup",
      "smart-history",
      "snooze-tabs",
      "link-scrolling",
      "compact-sidebar",
      "right-sidebar",
      "dual-toolbar",
      "arc-command-chrome",
    ]);
    expect(zen.editableRelativeDir).toBe("../layout");
    expect(zen.editableFiles).toEqual(["layout.json"]);
    expect(zen.editableDirs).toBeUndefined();

    const brave = NATIVE_EXTERNAL_APP_MANIFESTS.brave;
    expect(brave.version).toBe("1.101.66");
    expect(brave.bundleId).toBe("com.brave.Browser");
    expect(brave.teamId).toBe("KL8N8XSYF4");
    expect(brave.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(brave.urls[0]).toBe(
      "https://github.com/brave/brave-browser/releases/download/v1.101.66/Brave-Browser-arm64.dmg",
    );
    expect(brave.mods.map((m) => m.id)).toEqual([
      "ask-my-tabs",
      "vertical-tabs",
      "clean-toolbar",
      "compact-chrome",
    ]);
    expect(brave.editableRelativeDir).toBe("../layout");
    expect(brave.editableFiles).toEqual(["layout.json"]);
    expect(brave.editableDirs).toBeUndefined();
  });

  it("extracts Zen and Brave DMGs with quarantine-preserving ditto (--qtn) and enforces Gatekeeper + codesign verification", async () => {
    for (const id of ["zen", "brave"] as const) {
      const root = await makeTempDir();
      const payload = Buffer.from(`${id}-official-dmg`);
      const digest = NodeCrypto.createHash("sha256").update(payload).digest("hex");
      const manifests = {
        ...NATIVE_EXTERNAL_APP_MANIFESTS,
        [id]: { ...NATIVE_EXTERNAL_APP_MANIFESTS[id], sha256: digest },
      };
      const execCalls: Array<{ file: string; args: readonly string[] }> = [];
      const apps = createNativeExternalApps(
        root,
        true,
        makeRunner(id, {
          fetchImpl: async () => new Response(payload, { status: 200 }),
          execFile: async (file, args) => {
            execCalls.push({ file, args });
            if (file === "/usr/bin/codesign" && args[0] === "-dv") {
              return {
                stdout: "",
                stderr: `Identifier=${manifests[id].bundleId}\nTeamIdentifier=${manifests[id].teamId}\n`,
              };
            }
            if (file === "/usr/bin/ditto") {
              await createFakeBundle(
                args[args.length - 1]!,
                id,
                id === "brave" ? "159.1.101.66" : "1.26b",
              );
            }
            return { stdout: "", stderr: "" };
          },
        }),
        manifests,
      );

      const installed = await apps.install(id);
      expect(installed.installed).toBe(true);
      expect(installed.source).toBe("managed");
      expect(installed.verified).toBe(true);
      expect(installed.version).toBe(id === "brave" ? "1.101.66" : "1.26b");
      expect(installed.pinnedVersion).toBe(id === "brave" ? "1.101.66" : "1.26b");

      const dittoCall = execCalls.find((c) => c.file === "/usr/bin/ditto");
      expect(dittoCall?.args.slice(0, 3)).toEqual(["--norsrc", "--noextattr", "--qtn"]);
      expect(
        execCalls.some(
          (c) =>
            c.file === "/usr/sbin/spctl" &&
            c.args[0] === "--assess" &&
            c.args[1] === "--type" &&
            c.args[2] === "execute",
        ),
      ).toBe(true);

      // Gatekeeper rejection must fail install and leave no managed bundle behind.
      const failRoot = await makeTempDir();
      const rejected = createNativeExternalApps(
        failRoot,
        true,
        makeRunner(id, {
          fetchImpl: async () => new Response(payload, { status: 200 }),
          execFile: async (file, args) => {
            if (file === "/usr/bin/codesign" && args[0] === "-dv") {
              return {
                stdout: "",
                stderr: `Identifier=${manifests[id].bundleId}\nTeamIdentifier=${manifests[id].teamId}\n`,
              };
            }
            if (file === "/usr/bin/ditto") {
              await createFakeBundle(
                args[args.length - 1]!,
                id,
                id === "brave" ? "159.1.101.66" : "1.26b",
              );
            }
            if (file === "/usr/sbin/spctl") {
              throw new Error("rejected by Gatekeeper");
            }
            return { stdout: "", stderr: "" };
          },
        }),
        manifests,
      );
      await expect(rejected.install(id)).rejects.toThrow(/Apple Developer ID verification/);
      expect(
        await NodeFSP.stat(NodePath.join(failRoot, id, manifests[id].bundleName)).then(
          () => true,
          () => false,
        ),
      ).toBe(false);
    }
  });

  it("rejects incompatible older system Zen (1.25b/1.26a) and Brave (120.1.60.110) and installs verified managed bundles", async () => {
    const zenRoot = await makeTempDir();
    const zenSysDir = await makeTempDir();
    const oldZen = NodePath.join(zenSysDir, "Zen.app");
    await createFakeBundle(oldZen, "zen", "1.25b");
    const zenPayload = Buffer.from("zen-1.26b");
    const zenManifests = {
      ...NATIVE_EXTERNAL_APP_MANIFESTS,
      zen: {
        ...NATIVE_EXTERNAL_APP_MANIFESTS.zen,
        sha256: NodeCrypto.createHash("sha256").update(zenPayload).digest("hex"),
      },
    };
    const zenApps = createNativeExternalApps(
      zenRoot,
      true,
      makeRunner("zen", {
        systemSearchPaths: { zed: [], ghostty: [], zen: [oldZen], brave: [] },
        fetchImpl: async () => new Response(zenPayload, { status: 200 }),
      }),
      zenManifests,
    );
    expect((await zenApps.status("zen")).installed).toBe(false);
    const zenInstalled = await zenApps.install("zen");
    expect(zenInstalled.source).toBe("managed");
    expect(zenInstalled.version).toBe("1.26b");

    const braveRoot = await makeTempDir();
    const braveSysDir = await makeTempDir();
    const oldBrave = NodePath.join(braveSysDir, "Brave Browser.app");
    await createFakeBundle(oldBrave, "brave", "120.1.60.110");
    const bravePayload = Buffer.from("brave-1.101.66");
    const braveManifests = {
      ...NATIVE_EXTERNAL_APP_MANIFESTS,
      brave: {
        ...NATIVE_EXTERNAL_APP_MANIFESTS.brave,
        sha256: NodeCrypto.createHash("sha256").update(bravePayload).digest("hex"),
      },
    };
    const braveApps = createNativeExternalApps(
      braveRoot,
      true,
      makeRunner("brave", {
        systemSearchPaths: { zed: [], ghostty: [], zen: [], brave: [oldBrave] },
        fetchImpl: async () => new Response(bravePayload, { status: 200 }),
      }),
      braveManifests,
    );
    expect((await braveApps.status("brave")).installed).toBe(false);
    const braveInstalled = await braveApps.install("brave");
    expect(braveInstalled.source).toBe("managed");
    expect(braveInstalled.version).toBe("1.101.66");
    expect(
      await NodeFSP.readFile(NodePath.join(oldBrave, "Contents", "Info.plist"), "utf8"),
    ).toContain("120.1.60.110");
  });

  it("isolates Zen launches, applies reversible layout mods + sibling layout.json without exposing raw profile, and preserves browsing data on Undo/remove", async () => {
    const root = await makeTempDir();
    const managedZen = NodePath.join(root, "zen", "Zen.app");
    await createFakeBundle(managedZen, "zen", "1.26b");

    const spawned: Array<{ file: string; args: readonly string[]; env: NodeJS.ProcessEnv }> = [];
    let isRunning = false;
    const apps = createNativeExternalApps(
      root,
      true,
      makeRunner("zen", {
        spawn: (file, args, env) => {
          spawned.push({ file, args, env });
          isRunning = true;
          return { pid: process.pid };
        },
        execFile: async (file, args) => {
          if (file === "/usr/bin/codesign" && args[0] === "-dv") {
            return {
              stdout: "",
              stderr: `Identifier=${NATIVE_EXTERNAL_APP_MANIFESTS.zen.bundleId}\nTeamIdentifier=${NATIVE_EXTERNAL_APP_MANIFESTS.zen.teamId}\n`,
            };
          }
          if (file === "/bin/ps" && isRunning) {
            return {
              stdout: `S ${managedZen}/Contents/MacOS/zen --new-instance --no-remote --profile ${apps.profileDir("zen")}/zen-profile\n`,
              stderr: "",
            };
          }
          return { stdout: "", stderr: "" };
        },
      }),
    );

    const profileDir = apps.profileDir("zen");
    const zenProfileDir = NodePath.join(profileDir, "zen-profile");
    const layoutDir = NodePath.join(root, "zen", "layout");
    const layoutJsonPath = NodePath.join(layoutDir, "layout.json");
    const userJsPath = NodePath.join(zenProfileDir, "user.js");
    const prefsJsPath = NodePath.join(zenProfileDir, "prefs.js");
    const historyDb = NodePath.join(zenProfileDir, "places.sqlite");
    const cookiesDb = NodePath.join(zenProfileDir, "cookies.sqlite");

    // Seed personal browsing data and existing prefs in the isolated profile.
    await NodeFSP.mkdir(zenProfileDir, { recursive: true });
    await NodeFSP.writeFile(historyDb, "history-bytes");
    await NodeFSP.writeFile(cookiesDb, "cookie-bytes");
    await NodeFSP.writeFile(
      prefsJsPath,
      [
        'user_pref("browser.startup.homepage", "https://example.com");',
        'user_pref("zen.tabs.vertical.right-side", false);',
        "",
      ].join("\n"),
    );

    // 1. Starter mods apply reversibly and NEVER hide browser security toolbar.
    await apps.setMod("zen", "compact-sidebar", true);
    await apps.setMod("zen", "right-sidebar", true);
    const userJsWithMods = await NodeFSP.readFile(userJsPath, "utf8");
    expect(userJsWithMods).toContain('user_pref("zen.view.compact.enable-at-startup", true);');
    expect(userJsWithMods).toContain('user_pref("zen.view.compact.hide-toolbar", false);');
    expect(userJsWithMods).toContain('user_pref("zen.tabs.vertical.right-side", true);');

    // Simulate Zen copying user.js prefs into prefs.js during a session.
    await NodeFSP.writeFile(
      prefsJsPath,
      [
        'user_pref("browser.startup.homepage", "https://example.com");',
        'user_pref("zen.tabs.vertical.right-side", true);',
        'user_pref("zen.view.compact.enable-at-startup", true);',
        'user_pref("zen.view.compact.hide-toolbar", false);',
        "",
      ].join("\n"),
    );

    // 2. prepareEdit exposes ONLY clean sibling layout/ (never raw zen-profile or cookies/history).
    const session = await apps.prepareEdit("zen");
    expect(session.workspace).toBe(layoutDir);
    expect(session.workspace.startsWith(profileDir)).toBe(false);
    expect(session.prompt).toContain("layout.json");
    expect(session.prompt).toContain("not full Zen source code");
    // Backup must contain ONLY manifest.json (no cookies/history/prefs.js).
    const backupEntries = await NodeFSP.readdir(NodePath.join(root, "zen", "edit-backup"));
    expect(backupEntries).toEqual(["manifest.json"]);

    // 3. Reject non-allowlisted, security, default-browser, CSS/JS or out-of-range keys in layout.json.
    await NodeFSP.writeFile(
      layoutJsonPath,
      JSON.stringify({ hideToolbar: true, "security.tls.version.min": 1 }),
    );
    await expect(apps.launch("zen")).rejects.toThrow(/unsupported key/i);
    await NodeFSP.writeFile(layoutJsonPath, JSON.stringify({ sidebarMaxWidth: 9999 }));
    await expect(apps.launch("zen")).rejects.toThrow(/integer between 200 and 600/i);

    // 4. Write valid allowlisted layout.json, launch isolated Zen, verify args & applied prefs.
    await NodeFSP.writeFile(
      layoutJsonPath,
      JSON.stringify({ singleToolbar: false, showFullUrl: true, sidebarMaxWidth: 360 }, null, 2),
    );
    const launched = await apps.launch("zen");
    expect(launched.running).toBe(true);
    expect(spawned).toHaveLength(1);
    expect(spawned[0]!.file).toBe(NodePath.join(managedZen, "Contents", "MacOS", "zen"));
    expect(spawned[0]!.args).toEqual(["--new-instance", "--no-remote", "--profile", zenProfileDir]);
    expect(spawned[0]!.env.MOZ_NO_REMOTE).toBe("1");
    expect(spawned[0]!.env.MOZ_LEGACY_PROFILES).toBe("1");
    expect(spawned[0]!.env.XDG_CONFIG_HOME).toBe(NodePath.join(profileDir, "xdg"));

    const userJsAfterLayout = await NodeFSP.readFile(userJsPath, "utf8");
    expect(userJsAfterLayout).toContain('user_pref("zen.view.use-single-toolbar", false);');
    expect(userJsAfterLayout).toContain('user_pref("zen.browser-toolbar.full-url", true);');
    expect(userJsAfterLayout).toContain('user_pref("zen.view.sidebar-expanded.max-width", 360);');

    // Simulate Zen persisting layout prefs + new browsing history while running, then quitting.
    isRunning = false;
    await NodeFSP.writeFile(historyDb, "updated-history-bytes");
    await NodeFSP.writeFile(
      prefsJsPath,
      [
        'user_pref("browser.startup.homepage", "https://example.com");',
        'user_pref("zen.tabs.vertical.right-side", true);',
        'user_pref("zen.view.compact.enable-at-startup", true);',
        'user_pref("zen.view.compact.hide-toolbar", false);',
        'user_pref("zen.view.use-single-toolbar", false);',
        'user_pref("zen.browser-toolbar.full-url", true);',
        'user_pref("zen.view.sidebar-expanded.max-width", 360);',
        "",
      ].join("\n"),
    );

    // 5. Undo (rollbackEdit) restores ONLY layout.json and reverts ONLY the undone layout keys.
    const afterUndo = await apps.rollbackEdit("zen");
    expect(afterUndo.canRollbackEdit).toBe(false);
    expect(
      await NodeFSP.stat(layoutJsonPath).then(
        () => true,
        () => false,
      ),
    ).toBe(false);
    const userJsAfterUndo = await NodeFSP.readFile(userJsPath, "utf8");
    expect(userJsAfterUndo).not.toContain("zen.view.use-single-toolbar");
    expect(userJsAfterUndo).not.toContain("zen.view.sidebar-expanded.max-width");
    expect(userJsAfterUndo).toContain('user_pref("zen.tabs.vertical.right-side", true);');
    const prefsAfterUndo = await NodeFSP.readFile(prefsJsPath, "utf8");
    expect(prefsAfterUndo).not.toContain("zen.view.use-single-toolbar");
    expect(prefsAfterUndo).toContain(
      'user_pref("browser.startup.homepage", "https://example.com");',
    );
    expect(await NodeFSP.readFile(historyDb, "utf8")).toBe("updated-history-bytes");
    expect(await NodeFSP.readFile(cookiesDb, "utf8")).toBe("cookie-bytes");

    // 6. Removal reverts remaining managed layout prefs, deletes managed Zen.app, preserves browsing data.
    await apps.remove("zen");
    expect(
      await NodeFSP.stat(managedZen).then(
        () => true,
        () => false,
      ),
    ).toBe(false);
    expect(
      await NodeFSP.stat(userJsPath).then(
        () => true,
        () => false,
      ),
    ).toBe(false);
    const prefsAfterRemove = await NodeFSP.readFile(prefsJsPath, "utf8");
    expect(prefsAfterRemove).toContain('user_pref("zen.tabs.vertical.right-side", false);');
    expect(prefsAfterRemove).not.toContain("zen.view.compact.enable-at-startup");
    expect(prefsAfterRemove).toContain(
      'user_pref("browser.startup.homepage", "https://example.com");',
    );
    expect(await NodeFSP.readFile(historyDb, "utf8")).toBe("updated-history-bytes");
    expect(await NodeFSP.readFile(cookiesDb, "utf8")).toBe("cookie-bytes");
  });

  it("applies the Zen Arc command bar mod, lets layout.json override it, and reverts on disable", async () => {
    const root = await makeTempDir();
    const managedZen = NodePath.join(root, "zen", "Zen.app");
    await createFakeBundle(managedZen, "zen", "1.26b");
    const apps = createNativeExternalApps(root, true, makeRunner("zen"));
    const zenProfileDir = NodePath.join(apps.profileDir("zen"), "zen-profile");
    const userJsPath = NodePath.join(zenProfileDir, "user.js");
    const prefsJsPath = NodePath.join(zenProfileDir, "prefs.js");
    const layoutJsonPath = NodePath.join(root, "zen", "layout", "layout.json");
    await NodeFSP.mkdir(zenProfileDir, { recursive: true });
    await NodeFSP.writeFile(
      prefsJsPath,
      'user_pref("zen.urlbar.behavior", "default");\nuser_pref("zen.theme.border-radius", 8);\n',
    );

    await apps.setMod("zen", "arc-command-chrome", true);
    const userJs = await NodeFSP.readFile(userJsPath, "utf8");
    expect(userJs).toContain('user_pref("zen.urlbar.behavior", "float");');
    expect(userJs).toContain('user_pref("zen.view.compact.hide-toolbar", true);');
    expect(userJs).toContain('user_pref("zen.view.compact.enable-at-startup", true);');
    expect(userJs).toContain('user_pref("zen.view.use-single-toolbar", true);');
    expect(userJs).toContain('user_pref("zen.theme.border-radius", 14);');

    await NodeFSP.mkdir(NodePath.dirname(layoutJsonPath), { recursive: true });
    await NodeFSP.writeFile(layoutJsonPath, JSON.stringify({ urlbarBehavior: "sideways" }));
    await expect(apps.launch("zen")).rejects.toThrow(/urlbarBehavior/i);
    await NodeFSP.writeFile(layoutJsonPath, JSON.stringify({ borderRadius: 40 }));
    await expect(apps.launch("zen")).rejects.toThrow(/borderRadius/i);
    await NodeFSP.rm(layoutJsonPath);

    await apps.setMod("zen", "arc-command-chrome", false);
    const prefsAfter = await NodeFSP.readFile(prefsJsPath, "utf8");
    expect(prefsAfter).toContain('user_pref("zen.urlbar.behavior", "default");');
    expect(prefsAfter).toContain('user_pref("zen.theme.border-radius", 8);');
    expect(prefsAfter).not.toContain("compact.hide-toolbar");
  });

  it("isolates Brave launches, applies reversible layout mods + sibling layout.json without exposing Default profile, and preserves data on Undo/remove", async () => {
    const root = await makeTempDir();
    const managedBrave = NodePath.join(root, "brave", "Brave Browser.app");
    await createFakeBundle(managedBrave, "brave", "159.1.101.66");

    const spawned: Array<{ file: string; args: readonly string[]; env: NodeJS.ProcessEnv }> = [];
    let isRunning = false;
    const apps = createNativeExternalApps(
      root,
      true,
      makeRunner("brave", {
        spawn: (file, args, env) => {
          spawned.push({ file, args, env });
          isRunning = true;
          return { pid: process.pid };
        },
        execFile: async (file, args) => {
          if (file === "/usr/bin/codesign" && args[0] === "-dv") {
            return {
              stdout: "",
              stderr: `Identifier=${NATIVE_EXTERNAL_APP_MANIFESTS.brave.bundleId}\nTeamIdentifier=${NATIVE_EXTERNAL_APP_MANIFESTS.brave.teamId}\n`,
            };
          }
          if (file === "/bin/ps" && isRunning) {
            return {
              stdout: `S ${managedBrave}/Contents/MacOS/Brave Browser --user-data-dir=${apps.profileDir("brave")}/user-data\n`,
              stderr: "",
            };
          }
          return { stdout: "", stderr: "" };
        },
      }),
    );

    const profileDir = apps.profileDir("brave");
    const defaultProfileDir = NodePath.join(profileDir, "user-data", "Default");
    const prefsPath = NodePath.join(defaultProfileDir, "Preferences");
    const bookmarksPath = NodePath.join(defaultProfileDir, "Bookmarks");
    const cookiesPath = NodePath.join(defaultProfileDir, "Cookies");
    const layoutDir = NodePath.join(root, "brave", "layout");
    const layoutJsonPath = NodePath.join(layoutDir, "layout.json");

    await NodeFSP.mkdir(defaultProfileDir, { recursive: true });
    await NodeFSP.writeFile(bookmarksPath, '{"roots":{}}');
    await NodeFSP.writeFile(cookiesPath, "brave-cookies");
    await NodeFSP.writeFile(
      prefsPath,
      JSON.stringify(
        {
          safebrowsing: { enabled: true },
          browser: { show_home_button: true, custom_user_pref: "keep-me" },
        },
        null,
        2,
      ),
    );

    await apps.setMod("brave", "vertical-tabs", true);
    await apps.setMod("brave", "clean-toolbar", true);
    const prefsWithMods = JSON.parse(await NodeFSP.readFile(prefsPath, "utf8")) as Record<
      string,
      Record<string, unknown>
    >;
    expect(prefsWithMods.safebrowsing?.enabled).toBe(true);
    expect((prefsWithMods.brave?.tabs as Record<string, unknown>)?.vertical_tabs_enabled).toBe(
      true,
    );
    expect(prefsWithMods.brave?.show_brave_rewards_button).toBe(false);
    expect((prefsWithMods.brave?.ai_chat as Record<string, unknown>)?.show_toolbar_button).toBe(
      false,
    );

    // prepareEdit exposes ONLY clean sibling layout/ (never user-data/Default or cookies/history).
    const session = await apps.prepareEdit("brave");
    expect(session.workspace).toBe(layoutDir);
    expect(session.workspace.startsWith(profileDir)).toBe(false);
    expect(session.prompt).toContain("layout.json");
    expect(session.prompt).toContain("not full Brave source code");
    const backupEntries = await NodeFSP.readdir(NodePath.join(root, "brave", "edit-backup"));
    expect(backupEntries).toEqual(["manifest.json"]);

    // Reject non-allowlisted security/raw pref keys in layout.json.
    await NodeFSP.writeFile(layoutJsonPath, JSON.stringify({ "safebrowsing.enabled": false }));
    await expect(apps.launch("brave")).rejects.toThrow(/unsupported key/i);

    // Write valid allowlisted layout.json and launch isolated Brave.
    await NodeFSP.writeFile(
      layoutJsonPath,
      JSON.stringify({ verticalTabsOnRight: true, showBookmarkBar: true }, null, 2),
    );
    const launched = await apps.launch("brave");
    expect(launched.running).toBe(true);
    expect(spawned).toHaveLength(1);
    expect(spawned[0]!.file).toBe(
      NodePath.join(managedBrave, "Contents", "MacOS", "Brave Browser"),
    );
    expect(spawned[0]!.args).toEqual([
      `--user-data-dir=${NodePath.join(profileDir, "user-data")}`,
      `--disk-cache-dir=${NodePath.join(profileDir, "cache")}`,
      "--no-first-run",
      "--no-default-browser-check",
    ]);
    // Default launch must NOT attach --load-extension.
    expect(spawned[0]!.args.some((a) => a.startsWith("--load-extension"))).toBe(false);

    // Verify allowlisted layout overrides were applied while preserving user prefs & bookmarks.
    const prefsAfterLayout = JSON.parse(await NodeFSP.readFile(prefsPath, "utf8")) as Record<
      string,
      Record<string, unknown>
    >;
    expect((prefsAfterLayout.brave?.tabs as Record<string, unknown>)?.vertical_tabs_on_right).toBe(
      true,
    );
    expect(prefsAfterLayout.bookmark_bar?.show_on_all_tabs).toBe(true);
    expect(prefsAfterLayout.browser?.custom_user_pref).toBe("keep-me");

    // Simulate user updating unrelated browser preference during the session, then quitting.
    isRunning = false;
    prefsAfterLayout.browser!.custom_user_pref = "updated-by-user";
    await NodeFSP.writeFile(prefsPath, JSON.stringify(prefsAfterLayout, null, 2));

    // Undo restores layout.json and reverts ONLY the undone layout keys, keeping user data intact.
    await apps.rollbackEdit("brave");
    const prefsAfterUndo = JSON.parse(await NodeFSP.readFile(prefsPath, "utf8")) as Record<
      string,
      Record<string, unknown>
    >;
    expect((prefsAfterUndo.brave?.tabs as Record<string, unknown>)?.vertical_tabs_on_right).toBe(
      false,
    );
    expect(prefsAfterUndo.bookmark_bar).toBeUndefined();
    expect(prefsAfterUndo.browser?.custom_user_pref).toBe("updated-by-user");
    expect(await NodeFSP.readFile(bookmarksPath, "utf8")).toBe('{"roots":{}}');
    expect(await NodeFSP.readFile(cookiesPath, "utf8")).toBe("brave-cookies");

    // Removal reverts managed layout prefs, removes managed app, and preserves browsing data.
    await apps.remove("brave");
    expect(
      await NodeFSP.stat(managedBrave).then(
        () => true,
        () => false,
      ),
    ).toBe(false);
    const prefsAfterRemove = JSON.parse(await NodeFSP.readFile(prefsPath, "utf8")) as Record<
      string,
      unknown
    >;
    expect(prefsAfterRemove).toEqual({
      safebrowsing: { enabled: true },
      browser: { show_home_button: true, custom_user_pref: "updated-by-user" },
    });
    expect(await NodeFSP.readFile(bookmarksPath, "utf8")).toBe('{"roots":{}}');
    expect(await NodeFSP.readFile(cookiesPath, "utf8")).toBe("brave-cookies");
  });

  it("supports opt-in local WebExtension launch on Brave with validation and rejects unsupported/running launches honestly", async () => {
    const root = await makeTempDir();
    const managedBrave = NodePath.join(root, "brave", "Brave Browser.app");
    const managedZen = NodePath.join(root, "zen", "Zen.app");
    await createFakeBundle(managedBrave, "brave", "159.1.101.66");
    await createFakeBundle(managedZen, "zen", "1.26b");

    const extDir = await makeTempDir();
    await NodeFSP.writeFile(
      NodePath.join(extDir, "manifest.json"),
      JSON.stringify({ manifest_version: 3, name: "Local Dev Helper", version: "0.1.0" }),
    );
    const realExtDir = await NodeFSP.realpath(extDir);

    const spawned: Array<{ file: string; args: readonly string[] }> = [];
    let psRunning = false;
    const apps = createNativeExternalApps(
      root,
      true,
      makeRunner("brave", {
        spawn: (file, args) => {
          spawned.push({ file, args });
          psRunning = true;
          return { pid: process.pid };
        },
        execFile: async (file, args) => {
          if (file === "/usr/bin/codesign" && args[0] === "-dv") {
            const target = args[args.length - 1]!;
            const isZen = target.includes("Zen.app");
            const m = isZen
              ? NATIVE_EXTERNAL_APP_MANIFESTS.zen
              : NATIVE_EXTERNAL_APP_MANIFESTS.brave;
            return { stdout: "", stderr: `Identifier=${m.bundleId}\nTeamIdentifier=${m.teamId}\n` };
          }
          if (file === "/bin/ps" && psRunning) {
            return {
              stdout: `S ${managedBrave}/Contents/MacOS/Brave Browser --user-data-dir=${apps.profileDir("brave")}/user-data\n`,
              stderr: "",
            };
          }
          return { stdout: "", stderr: "" };
        },
      }),
    );

    // 1. Brave accepts valid opt-in unpacked extension directory via --load-extension without disabling other extensions.
    await apps.launch("brave", { localExtensionDirs: [extDir, extDir] });
    expect(spawned).toHaveLength(1);
    expect(spawned[0]!.args).toContain(`--load-extension=${realExtDir}`);
    expect(spawned[0]!.args.some((a) => a.startsWith("--disable-extensions-except"))).toBe(false);

    // 2. Launching with opt-in local WebExtensions while isolated Brave is already running rejects clearly (never silently drops flag via open -a).
    psRunning = true;
    await expect(apps.launch("brave", { localExtensionDirs: [extDir] })).rejects.toThrow(
      /Quit the running isolated Brave Browser/i,
    );
    psRunning = false;

    // 3. Invalid extension dirs (missing manifest, invalid manifest_version, comma in path) are rejected before spawn.
    const emptyExt = await makeTempDir();
    await expect(apps.launch("brave", { localExtensionDirs: [emptyExt] })).rejects.toThrow(
      /missing manifest\.json/i,
    );
    await NodeFSP.writeFile(
      NodePath.join(emptyExt, "manifest.json"),
      JSON.stringify({ manifest_version: 99, name: "Bad" }),
    );
    await expect(apps.launch("brave", { localExtensionDirs: [emptyExt] })).rejects.toThrow(
      /manifest_version 2 or 3/i,
    );
    await expect(
      apps.launch("brave", { localExtensionDirs: ["/tmp/bad,comma/ext"] }),
    ).rejects.toThrow(/commas or control characters/i);

    // 4. Zen rejects CLI local WebExtension launch honestly.
    await expect(apps.launch("zen", { localExtensionDirs: [extDir] })).rejects.toThrow(
      /about:debugging/i,
    );
  });

  it("rejects symlinked browser layout directory or layout.json on prepareEdit and launch", async () => {
    const root = await makeTempDir();
    const managedZen = NodePath.join(root, "zen", "Zen.app");
    await createFakeBundle(managedZen, "zen", "1.26b");
    const outside = await makeTempDir();
    await NodeFSP.writeFile(NodePath.join(outside, "layout.json"), '{"compactSidebar": true}');

    const apps = createNativeExternalApps(root, true, makeRunner("zen"));
    const layoutDir = NodePath.join(root, "zen", "layout");
    await NodeFSP.symlink(outside, layoutDir);

    await expect(apps.prepareEdit("zen")).rejects.toThrow(/real directory/i);
    await expect(apps.launch("zen")).rejects.toThrow(/real directory/i);

    await NodeFSP.rm(layoutDir, { force: true });
    await NodeFSP.mkdir(layoutDir, { recursive: true });
    await NodeFSP.symlink(
      NodePath.join(outside, "layout.json"),
      NodePath.join(layoutDir, "layout.json"),
    );
    await expect(apps.prepareEdit("zen")).rejects.toThrow(/regular file/i);
    await expect(apps.launch("zen")).rejects.toThrow(/regular file/i);
  });

  it("blocks live profile writes while Zen/Brave is running and prevents duplicate isolated launches on repeated Open for both managed and system apps", async () => {
    for (const id of ["zen", "brave"] as const) {
      const root = await makeTempDir();
      const systemDir = await makeTempDir();
      const manifest = NATIVE_EXTERNAL_APP_MANIFESTS[id];
      const systemApp = NodePath.join(systemDir, manifest.bundleName);
      await createFakeBundle(systemApp, id, id === "brave" ? "159.1.101.66" : "1.26b");

      const spawned: Array<{ file: string; args: readonly string[] }> = [];
      const openCalls: string[][] = [];
      let isRunning = false;
      const apps = createNativeExternalApps(
        root,
        true,
        makeRunner(id, {
          systemSearchPaths: {
            zed: [],
            ghostty: [],
            zen: id === "zen" ? [systemApp] : [],
            brave: id === "brave" ? [systemApp] : [],
          },
          spawn: (file, args) => {
            spawned.push({ file, args });
            isRunning = true;
            return { pid: process.pid };
          },
          execFile: async (file, args) => {
            if (file === "/usr/bin/codesign" && args[0] === "-dv") {
              return {
                stdout: "",
                stderr: `Identifier=${manifest.bundleId}\nTeamIdentifier=${manifest.teamId}\n`,
              };
            }
            if (file === "/usr/bin/open") {
              openCalls.push([...args]);
            }
            if (file === "/bin/ps" && isRunning) {
              return {
                stdout: `S ${systemApp}/Contents/MacOS/${manifest.executableName} ${spawned.at(-1)!.args.join(" ")}\n`,
                stderr: "",
              };
            }
            return { stdout: "", stderr: "" };
          },
        }),
      );

      // Prepare backup before launch so we can verify rollbackEdit is blocked while running.
      await apps.prepareEdit(id);
      const firstLaunch = await apps.launch(id);
      expect(firstLaunch.running).toBe(true);
      expect(firstLaunch.source).toBe("system");
      expect(spawned).toHaveLength(1);

      const layoutPath = NodePath.join(root, id, "layout", "layout.json");
      await NodeFSP.writeFile(
        layoutPath,
        JSON.stringify(id === "zen" ? { sidebarOnRight: true } : { verticalTabs: true }),
      );
      const liveProfileFile =
        id === "zen"
          ? NodePath.join(apps.profileDir(id), "zen-profile", "user.js")
          : NodePath.join(apps.profileDir(id), "user-data", "Default", "Preferences");

      // Repeated Open on a running system browser must NOT spawn a duplicate run, must NOT call `open -a`
      // (which could focus a personal browser), and must NOT write layout.json into the live profile.
      const secondLaunch = await apps.launch(id);
      expect(secondLaunch.running).toBe(true);
      expect(spawned).toHaveLength(1);
      expect(openCalls).toHaveLength(0);
      expect(
        await NodeFSP.stat(liveProfileFile).then(
          () => true,
          () => false,
        ),
      ).toBe(false);

      // Live profile mutations are rejected while running, while prepareEdit still snapshots layout/ without racing live profile.
      const firstMod =
        (await apps.status(id)).mods.find((mod) => !mod.unavailable)?.id ?? manifest.mods[0]!.id;
      await expect(apps.setMod(id, firstMod, true)).rejects.toThrow(/Quit the running isolated/i);
      await expect(apps.rollbackEdit(id)).rejects.toThrow(/Quit the running isolated/i);
      await expect(apps.remove(id)).rejects.toThrow(/Quit the running isolated/i);
      await apps.install(id);
      await apps.prepareEdit(id);
      expect(
        await NodeFSP.stat(liveProfileFile).then(
          () => true,
          () => false,
        ),
      ).toBe(false);

      // After the browser quits, layout edits apply cleanly on next launch.
      isRunning = false;
      const relaunched = await apps.launch(id);
      expect(relaunched.running).toBe(true);
      expect(spawned).toHaveLength(2);
      expect(
        await NodeFSP.stat(liveProfileFile).then(
          () => true,
          () => false,
        ),
      ).toBe(true);
    }

    // A second Open targets the isolated Zen process without spawning or racing live profile.
    const managedRoot = await makeTempDir();
    const managedZen = NodePath.join(managedRoot, "zen", "Zen.app");
    await createFakeBundle(managedZen, "zen", "1.26b");
    const managedSpawned: string[] = [];
    const managedOpens: string[][] = [];
    let managedRunning = false;
    const managedApps = createNativeExternalApps(
      managedRoot,
      true,
      makeRunner("zen", {
        spawn: (file) => {
          managedSpawned.push(file);
          managedRunning = true;
          return { pid: process.pid };
        },
        execFile: async (file, args) => {
          if (file === "/usr/bin/codesign" && args[0] === "-dv") {
            return {
              stdout: "",
              stderr: `Identifier=${NATIVE_EXTERNAL_APP_MANIFESTS.zen.bundleId}\nTeamIdentifier=${NATIVE_EXTERNAL_APP_MANIFESTS.zen.teamId}\n`,
            };
          }
          if (file === "/usr/bin/open" || file === "/usr/bin/osascript")
            managedOpens.push([file, ...args]);
          if (file === "/bin/ps" && managedRunning) {
            return {
              stdout: `S ${managedZen}/Contents/MacOS/zen --profile ${managedApps.profileDir("zen")}/zen-profile\n`,
              stderr: "",
            };
          }
          return { stdout: "", stderr: "" };
        },
      }),
    );
    await managedApps.launch("zen");
    await NodeFSP.writeFile(
      NodePath.join(managedRoot, "zen", "layout", "layout.json"),
      JSON.stringify({ sidebarOnRight: true }),
    );
    await managedApps.launch("zen");
    expect(managedSpawned).toHaveLength(1);
    expect(managedOpens).toEqual([
      [
        "/usr/bin/osascript",
        "-l",
        "JavaScript",
        "-e",
        expect.any(String),
        String(process.pid),
        managedSpawned[0],
      ],
    ]);
    expect(
      await NodeFSP.stat(
        NodePath.join(managedApps.profileDir("zen"), "zen-profile", "user.js"),
      ).then(
        () => true,
        () => false,
      ),
    ).toBe(false);
  });

  it("opens Brave after its own update leaves Finder metadata inside, but not after other changes", async () => {
    const root = await makeTempDir();
    const managed = NodePath.join(root, "brave", NATIVE_EXTERNAL_APP_MANIFESTS.brave.bundleName);
    const system = NodePath.join(root, "system", "Brave Browser.app");
    await createFakeBundle(managed, "brave", "159.1.101.68");
    await createFakeBundle(system, "brave");
    const runner = makeRunner("brave");
    const metadata = new Set([managed, system]);
    const cleaned: string[] = [];
    let tampered = true;
    let signer = "OTHER";
    let command = "";
    const spawn = vi.fn((file: string, args: readonly string[]) => {
      command = [file, ...args].join(" ");
      return { pid: process.pid };
    });
    const apps = createNativeExternalApps(root, true, {
      ...runner,
      systemSearchPaths: { ...runner.systemSearchPaths, brave: [system] },
      spawn,
      execFile: async (file, args) => {
        const target = args[args.length - 1]!;
        if (file === "/usr/bin/codesign" && args[0] === "-dv" && signer)
          return { stdout: "", stderr: `Identifier=com.brave.Browser\nTeamIdentifier=${signer}\n` };
        if (file === "/usr/bin/codesign" && args[0] === "--verify") {
          if (tampered) throw new Error("a sealed resource is missing or invalid");
          if (metadata.has(target)) throw new Error("Finder information not allowed");
        }
        if (file === "/usr/bin/xattr") {
          cleaned.push(target);
          metadata.delete(target);
        }
        if (file === "/bin/ps") return { stdout: command && `S    ${command}`, stderr: "" };
        return runner.execFile(file, args);
      },
    });

    // Another developer's app is refused before anything in it is changed.
    await expect(apps.launch("brave")).rejects.toThrow(/^Could not verify Brave Browser/);
    expect(cleaned).toEqual([]);

    signer = "";
    await expect(apps.launch("brave")).rejects.toThrow(/^Could not verify Brave Browser/);
    expect(spawn).not.toHaveBeenCalled();

    tampered = false;
    metadata.add(managed);
    await expect(apps.launch("brave")).resolves.toMatchObject({
      running: true,
      source: "managed",
      version: "1.101.68",
    });
    expect(spawn).toHaveBeenCalledTimes(1);
    const launched = command;
    command = launched.replace(/ --user-data-dir=.*? --disk-cache-dir=/, " --disk-cache-dir=");
    expect((await apps.status("brave")).running).toBe(false);
    command = launched.replace("/user-data ", "/user-data-other ");
    expect((await apps.status("brave")).running).toBe(false);
    command = launched;
    expect((await apps.status("brave")).running).toBe(true);
    // The person's own copy is never changed.
    expect(new Set(cleaned)).toEqual(new Set([managed]));
  });

  it("keeps using Zen after it restarts itself, and ignores a copy on another profile", async () => {
    const root = await makeTempDir();
    const bundle = NodePath.join(root, "zen", NATIVE_EXTERNAL_APP_MANIFESTS.zen.bundleName);
    await createFakeBundle(bundle, "zen");
    const executable = NodePath.join(bundle, "Contents", "MacOS", "zen");
    const original = NodeChildProcess.spawn("/bin/sleep", ["60"]);
    const exited = new Promise((resolve) => original.once("exit", resolve));
    const signature = makeRunner("zen").execFile;
    let args: readonly string[] = [];
    let profile = "/Users/person/Library/Application Support/zen/Profiles/default";
    const spawn = vi.fn((_file: string, launchArgs: readonly string[]) => {
      args = launchArgs;
      return original;
    });
    const apps = createNativeExternalApps(
      root,
      true,
      makeRunner("zen", {
        startupCheckMs: 1,
        spawn,
        execFile: async (file, fileArgs) => {
          if (file === "/usr/bin/osascript") return { stdout: "1\n", stderr: "" };
          if (file === "/bin/ps" && fileArgs[0] === "-p")
            return { stdout: `S ${executable} ${args.join(" ")}\n`, stderr: "" };
          if (file === "/bin/ps")
            return {
              stdout: [
                "    1     0 S    /sbin/launchd",
                `${process.pid}     1 S    ${executable} -foreground`,
                `99999 ${process.pid} S    ${bundle}/Contents/MacOS/plugin-container -profile ${profile} tab`,
              ].join("\n"),
              stderr: "",
            };
          return signature(file, fileArgs);
        },
      }),
    );
    try {
      await apps.launch("zen");
      original.kill();
      await exited;
      expect((await apps.status("zen")).running).toBe(false);

      profile = NodePath.join(apps.profileDir("zen"), "zen-profile-other");
      expect((await apps.status("zen")).running).toBe(false);
      profile = NodePath.join(apps.profileDir("zen"), "zen-profile");
      expect((await apps.status("zen")).running).toBe(true);
      await apps.launch("zen");
      expect(spawn).toHaveBeenCalledTimes(1);
    } finally {
      original.kill();
    }
  });

  it.each(["brave", "zen", "ghostty"] as const)(
    "opens a window in a running %s that has none, on the same profile",
    async (id) => {
      const root = await makeTempDir();
      const manifest = NATIVE_EXTERNAL_APP_MANIFESTS[id];
      const bundle = NodePath.join(root, id, manifest.bundleName);
      await createFakeBundle(bundle, id);
      const executable = NodePath.join(bundle, "Contents", "MacOS", manifest.executableName);
      const spawned: Array<{ args: readonly string[]; env: NodeJS.ProcessEnv }> = [];
      const signature = makeRunner(id).execFile;
      let windows = "1";
      let started = false;
      let second: { pid?: number; exitCode?: number } = { exitCode: 0 };
      const apps = createNativeExternalApps(
        root,
        true,
        makeRunner(id, {
          startupCheckMs: 1,
          spawn: (_file, args, env) => {
            spawned.push({ args, env });
            const first = !started;
            started = true;
            return first ? { pid: process.pid } : second;
          },
          execFile: async (file, args) => {
            if (file === "/usr/bin/osascript") return { stdout: windows + "\n", stderr: "" };
            if (file === "/bin/ps" && started)
              return {
                stdout: `S ${executable} ${spawned[0]!.args.join(" ")}\n`,
                stderr: "",
              };
            return signature(file, args);
          },
        }),
      );
      const record = async () =>
        JSON.parse(
          await NodeFSP.readFile(NodePath.join(root, id, "runtime", "launched.json"), "utf8"),
        ) as { pid: number };

      await apps.launch(id);
      await apps.launch(id);
      expect(spawned).toHaveLength(1);

      windows = "offscreen";
      await expect(apps.launch(id)).rejects.toThrow(/switch to its Space/);
      expect(spawned).toHaveLength(1);
      windows = "0";
      await apps.launch(id);
      // Ghostty would start a second copy instead of handing over.
      if (id === "ghostty") return expect(spawned).toHaveLength(1);
      expect(spawned).toHaveLength(2);
      const [first, again] = spawned;
      expect(again!.args).toEqual(
        first!.args.filter((arg) => arg !== "--new-instance" && arg !== "--no-remote"),
      );
      expect(again!.args.join(" ")).toContain(apps.profileDir(id));
      expect(again!.env.MOZ_NO_REMOTE).toBeUndefined();
      expect((await record()).pid).toBe(process.pid);

      second = { exitCode: 21 };
      await expect(apps.launch(id)).rejects.toThrow(
        `Could not open a ${manifest.name} window. Quit it and try again.`,
      );
      expect((await record()).pid).toBe(process.pid);
    },
  );

  it("follows a browser that quits during the handover, and stops a start that hangs", async () => {
    const root = await makeTempDir();
    const bundle = NodePath.join(root, "brave", NATIVE_EXTERNAL_APP_MANIFESTS.brave.bundleName);
    await createFakeBundle(bundle, "brave");
    const executable = NodePath.join(bundle, "Contents", "MacOS", "Brave Browser");
    const original = NodeChildProcess.spawn("/bin/sleep", ["60"]);
    const hung = NodeChildProcess.spawn("/bin/sleep", ["60"]);
    const hungExit = new Promise((resolve) => hung.once("exit", resolve));
    try {
      let starts = 0;
      let args: readonly string[] = [];
      const signature = makeRunner("brave").execFile;
      const apps = createNativeExternalApps(
        root,
        true,
        makeRunner("brave", {
          startupCheckMs: 20,
          spawn: (_file, launchArgs) => {
            args = launchArgs;
            starts++;
            if (starts === 1) return original;
            if (starts === 3) return hung;
            original.kill();
            return { pid: process.pid, once: () => {} };
          },
          execFile: async (file, fileArgs) => {
            if (file === "/usr/bin/osascript") return { stdout: "0\n", stderr: "" };
            if (file === "/bin/ps" && starts)
              return { stdout: `S ${executable} ${args.join(" ")}\n`, stderr: "" };
            return signature(file, fileArgs);
          },
        }),
      );
      const recorded = async () =>
        JSON.parse(
          await NodeFSP.readFile(NodePath.join(root, "brave", "runtime", "launched.json"), "utf8"),
        ).pid as number;

      await apps.launch("brave");
      expect(await recorded()).toBe(original.pid);
      await apps.launch("brave");
      expect(await recorded()).toBe(process.pid);
      await expect(apps.launch("brave")).rejects.toThrow(/Could not open a .* window/);
      await hungExit;
      expect(await recorded()).toBe(process.pid);
    } finally {
      original.kill();
      hung.kill();
    }
  });

  it("refuses unavailable Zen add-on mods, keeps layout prefs working, and lets existing profiles turn recorded add-on mods off", async () => {
    const root = await makeTempDir();
    const managedZen = NodePath.join(root, "zen", "Zen.app");
    await createFakeBundle(managedZen, "zen", "1.26b");
    const apps = createNativeExternalApps(root, true, makeRunner("zen"));

    const profileDir = apps.profileDir("zen");
    const userJsPath = NodePath.join(profileDir, "zen-profile", "user.js");
    const userContentPath = NodePath.join(profileDir, "zen-profile", "chrome", "userContent.css");
    const stagedDir = NodePath.join(profileDir, "extensions", "browser-tools");
    const stagedManifest = NodePath.join(stagedDir, "manifest.json");
    const statePath = NodePath.join(root, "zen", "state.json");

    const unavailableZenMods = [
      "agent-split-view",
      "ask-my-tabs",
      "website-redesign",
      "tab-cleanup",
      "smart-history",
      "snooze-tabs",
      "link-scrolling",
    ];

    for (const modId of unavailableZenMods) {
      await expect(apps.setMod("zen", modId, true)).rejects.toThrow(
        "This mod isn't available in Zen yet.",
      );
    }

    const afterRefusal = await apps.status("zen");
    expect(afterRefusal.enabledMods).toEqual([]);
    for (const modId of unavailableZenMods) {
      expect(afterRefusal.mods.find((mod) => mod.id === modId)).toMatchObject({
        enabled: false,
        unavailable: "This mod isn't available in Zen yet.",
      });
    }

    // Preference-only Zen layout mods continue to work.
    await apps.setMod("zen", "compact-sidebar", true);
    const userJs = await NodeFSP.readFile(userJsPath, "utf8");
    expect(userJs).toContain('user_pref("zen.view.compact.enable-at-startup", true);');
    expect(userJs).not.toContain("xpinstall.signatures.required");

    // Existing profile with previously recorded Zen add-on mods can still report clearly and turn them off.
    await NodeFSP.mkdir(stagedDir, { recursive: true });
    await NodeFSP.writeFile(stagedManifest, "{}");
    await NodeFSP.mkdir(NodePath.dirname(userContentPath), { recursive: true });
    await NodeFSP.writeFile(
      userContentPath,
      "/* BEGIN AGENT NATIVE MANAGED SITE STYLES */\n/* placeholder */\n/* END AGENT NATIVE MANAGED SITE STYLES */\n",
    );
    const existingState = JSON.parse(await NodeFSP.readFile(statePath, "utf8")) as {
      enabledMods: string[];
    };
    await NodeFSP.writeFile(
      statePath,
      JSON.stringify({
        ...existingState,
        enabledMods: ["compact-sidebar", "snooze-tabs", "link-scrolling"],
      }),
    );

    const legacyStatus = await apps.status("zen");
    expect(legacyStatus.enabledMods).toEqual(["compact-sidebar"]);
    expect(legacyStatus.mods.find((mod) => mod.id === "snooze-tabs")).toMatchObject({
      enabled: true,
      unavailable: "This mod isn't available in Zen yet.",
    });
    expect(legacyStatus.mods.find((mod) => mod.id === "link-scrolling")).toMatchObject({
      enabled: true,
      unavailable: "This mod isn't available in Zen yet.",
    });

    await apps.setMod("zen", "snooze-tabs", false);
    await apps.setMod("zen", "link-scrolling", false);
    const afterCleanup = await apps.status("zen");
    expect(afterCleanup.enabledMods).toEqual(["compact-sidebar"]);
    expect(afterCleanup.mods.find((mod) => mod.id === "snooze-tabs")?.enabled).toBe(false);
    expect(afterCleanup.mods.find((mod) => mod.id === "link-scrolling")?.enabled).toBe(false);
    expect(
      await NodeFSP.stat(stagedManifest).then(
        () => true,
        () => false,
      ),
    ).toBe(false);
    expect(
      await NodeFSP.stat(userContentPath).then(
        () => true,
        () => false,
      ),
    ).toBe(false);

    await apps.setMod("zen", "compact-sidebar", false);
  });

  it("stages and loads Chromium browser-tools automatically for Brave Ask My Tabs, and cleans up on disable", async () => {
    const root = await makeTempDir();
    const managedBrave = NodePath.join(root, "brave", "Brave Browser.app");
    await createFakeBundle(managedBrave, "brave", "159.1.101.66");

    const spawned: Array<{ args: readonly string[] }> = [];
    const apps = createNativeExternalApps(
      root,
      true,
      makeRunner("brave", {
        spawn: (_file, args) => {
          spawned.push({ args });
          return { pid: process.pid };
        },
        execFile: async (file, args) => {
          if (file === "/usr/bin/codesign" && args[0] === "-dv") {
            return {
              stdout: "",
              stderr: `Identifier=${NATIVE_EXTERNAL_APP_MANIFESTS.brave.bundleId}\nTeamIdentifier=${NATIVE_EXTERNAL_APP_MANIFESTS.brave.teamId}\n`,
            };
          }
          return { stdout: "", stderr: "" };
        },
      }),
    );

    const profileDir = apps.profileDir("brave");
    const stagedDir = NodePath.join(profileDir, "extensions", "browser-tools");
    const stagedManifest = NodePath.join(stagedDir, "manifest.json");

    await apps.setMod("brave", "ask-my-tabs", true);

    const crManifest = JSON.parse(await NodeFSP.readFile(stagedManifest, "utf8"));
    expect(crManifest.manifest_version).toBe(3);
    expect(crManifest.background).toEqual({ service_worker: "background.js" });
    expect("sidebar_action" in crManifest).toBe(false);
    expect(await NodeFSP.readFile(NodePath.join(stagedDir, "enabled-mods.js"), "utf8")).toContain(
      '"commandCenter":false',
    );

    await apps.launch("brave");
    expect(spawned).toHaveLength(1);
    expect(spawned[0]!.args).toContain(`--load-extension=${stagedDir}`);

    await apps.setMod("brave", "ask-my-tabs", false);
    expect(
      await NodeFSP.stat(stagedManifest).then(
        () => true,
        () => false,
      ),
    ).toBe(false);

    await apps.launch("brave");
    expect(spawned).toHaveLength(2);
    expect(spawned[1]!.args.some((a) => a.startsWith("--load-extension="))).toBe(false);
  });
});
