// oxlint-disable effecttsgo/node-builtin-import -- Native launch tests use disposable folders and a synthetic DMG.
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { describe, expect, it, vi } from "vite-plus/test";
import {
  NATIVE_EXTERNAL_APP_MANIFESTS,
  createNativeExternalApps,
  type NativeExternalRunner,
} from "./NativeExternalApp.ts";

const cases = [
  {
    id: "compositor",
    artifact: "macosArm64Dmg",
    preset: "follow-system",
    toggle: "navigator",
    toggleKey: "navigator.visible",
    key: "compositorAppearance",
    value: "Auto",
    override: "Light",
    forbidden: { mcpAccess: "allowed" },
    fixed: ["-mcpAccess", "denied"],
  },
  {
    id: "rustyfiles",
    artifact: "macosUniversalDmg",
    preset: "solid-surface",
    toggle: "adaptive-layout",
    toggleKey: "adaptiveLayout",
    key: "material",
    value: "solid",
    override: "finder",
    forbidden: { startupPages: ["/private"] },
    fixed: ["-startup", "home", "-scriptState", "NO"],
  },
] as const;

function fixture(
  root: string,
  id: (typeof cases)[number]["id"] | "bruno" | "drawio",
  minDarwinMajor = 0,
  release?: { version: string; downloading?: () => Promise<void> },
) {
  const pinned = NATIVE_EXTERNAL_APP_MANIFESTS[id];
  const manifest = release
    ? {
        ...pinned,
        version: release.version,
        minCompatibleVersion: release.version,
        normalizeVersion: (v: string) => (v === release.version ? v : null),
      }
    : pinned;
  const body = `synthetic ${id} image`;
  const launches: { file: string; args: readonly string[]; env: NodeJS.ProcessEnv }[] = [];
  const makeHelper = () => ({
    prepare: vi.fn(async () => "test-helper"),
    start: vi.fn(async (_pid: number, _path: string) => {}),
    stop: vi.fn(),
  });
  const helper = makeHelper();
  const comparison = makeHelper();
  const helpers = new Map<string, typeof helper>();
  let live = false;
  let registered = false;
  const runner: NativeExternalRunner = {
    createStoreTool: (_bundle, _profile, key) => {
      const tool =
        id === "bruno" ? makeHelper() : key === "compare-revisions" ? comparison : helper;
      helpers.set(key, tool);
      return tool;
    },
    fetchImpl: async () => {
      await release?.downloading?.();
      return new Response(body);
    },
    execFile: async (file, args) => {
      if (file === "/usr/bin/osascript") return { stdout: registered ? "1" : "0", stderr: "" };
      if (file === "/bin/ps" && live) {
        return { stdout: "S " + launches.at(-1)?.args.join(" "), stderr: "" };
      }
      if (file === "/usr/bin/ditto") {
        const contents = NodePath.join(args.at(-1)!, "Contents");
        await NodeFSP.mkdir(NodePath.join(contents, "MacOS"), { recursive: true });
        await NodeFSP.writeFile(NodePath.join(contents, "MacOS", manifest.executableName), "");
        await NodeFSP.writeFile(
          NodePath.join(contents, "Info.plist"),
          `<plist><dict><key>CFBundleIdentifier</key><string>${manifest.bundleId}</string>
          <key>CFBundleShortVersionString</key><string>${manifest.version}</string></dict></plist>`,
        );
      }
      const stderr =
        file === "/usr/bin/codesign" && args[0] === "-dv"
          ? `Identifier=${manifest.bundleId}\nTeamIdentifier=${manifest.teamId}\n`
          : "";
      return { stdout: "", stderr };
    },
    spawn: (file, args, env) => {
      launches.push({ file, args, env });
      return live ? { pid: process.pid } : { exitCode: 0 };
    },
  };
  const apps = createNativeExternalApps(root, true, runner, {
    ...NATIVE_EXTERNAL_APP_MANIFESTS,
    [id]: {
      ...manifest,
      minDarwinMajor,
      bytes: body.length,
      sha256: NodeCrypto.createHash("sha256").update(body).digest("hex"),
    },
  });
  return {
    apps,
    launches,
    manifest,
    helper,
    helpers,

    comparison,
    run: (visible = true) => {
      registered = visible;
      live = true;
    },
  };
}

it("keeps Compositor 1.9.5 on Open and Get until a confirmed update, retaining projects and mods", async () => {
  await using tmp = await NodeFSP.mkdtempDisposable(NodePath.join(NodeOS.tmpdir(), "comp-"));
  const id = "compositor";
  const old = fixture(tmp.path, id, 0, { version: "1.9.5" });
  const installed = await old.apps.install(id);
  const project = NodePath.join(installed.profileDir, "home", "sample.comp");
  await NodeFSP.writeFile(project, "project");
  await old.apps.setMod(id, "navigator", true);
  const download = vi.fn(async () => {});
  const next = fixture(tmp.path, id, 0, { version: "2.2.1", downloading: download });
  expect(await next.apps.status(id)).toMatchObject({
    installed: true,
    version: "1.9.5",
    pinnedVersion: "2.2.1",
  });
  await next.apps.launch(id);
  expect(next.launches).toHaveLength(1);
  expect((await next.apps.install(id)).version).toBe("1.9.5");
  expect(download).not.toHaveBeenCalled();
  const running = fixture(tmp.path, id, 0, { version: "2.2.1" });
  running.run();
  await expect(running.apps.updateCompositor()).rejects.toThrow(/Quit/);
  download.mockRejectedValueOnce(new Error("offline"));
  await expect(next.apps.updateCompositor()).rejects.toThrow();
  expect((await next.apps.status(id)).version).toBe("1.9.5");
  expect(await next.apps.updateCompositor()).toMatchObject({
    version: "2.2.1",
    enabledMods: ["navigator"],
  });
  expect(await NodeFSP.readFile(project, "utf8")).toBe("project");
  await expect(next.apps.updateCompositor()).rejects.toThrow(/changed/);
  await expect(old.apps.install(id)).rejects.toThrow(/changed/);
  expect((await next.apps.status(id)).version).toBe("2.2.1");
});

it("keeps the Compositor project version through uninstall and refuses an older pin", async () => {
  await using tmp = await NodeFSP.mkdtempDisposable(NodePath.join(NodeOS.tmpdir(), "comp-"));
  const id = "compositor";
  const next = fixture(tmp.path, id, 0, { version: "2.2.1" });
  const { appPath, profileDir } = await next.apps.install(id);
  const project = NodePath.join(profileDir, "home", "project.comp");
  await NodeFSP.writeFile(project, "format 25");
  await next.apps.remove(id);
  const downloading = vi.fn(async () => {});
  const old = fixture(tmp.path, id, 0, { version: "1.9.5", downloading });
  await expect(old.apps.install(id)).rejects.toThrow(/newer version of Compositor/);
  expect(downloading).not.toHaveBeenCalled();
  await expect(NodeFSP.stat(appPath!)).rejects.toMatchObject({ code: "ENOENT" });
  expect((await next.apps.install(id)).version).toBe("2.2.1");
  expect(await NodeFSP.readFile(project, "utf8")).toBe("format 25");
});

it.each(["intact", "missing", "broken"])(
  "restores signed Compositor between renames with a %s receipt",
  async (receipt) => {
    await using tmp = await NodeFSP.mkdtempDisposable(NodePath.join(NodeOS.tmpdir(), "comp-"));
    const id = "compositor";
    const old = fixture(tmp.path, id, 0, { version: "1.9.5" });
    const { appPath } = await old.apps.install(id);
    const state = NodePath.join(NodePath.dirname(appPath!), "state.json");
    if (receipt === "missing") await NodeFSP.unlink(state);
    if (receipt === "broken") await NodeFSP.writeFile(state, "{");
    const backup = appPath + ".prev-" + NodeCrypto.randomUUID();
    await NodeFSP.rename(appPath!, backup);
    const next = fixture(tmp.path, id, 0, { version: "2.2.1" });
    expect(await next.apps.status(id)).toMatchObject({
      installed: true,
      appPath,
      version: "1.9.5",
      verified: true,
    });
    await expect(NodeFSP.stat(backup)).rejects.toMatchObject({ code: "ENOENT" });
    expect((await next.apps.install(id)).version).toBe("1.9.5");
    expect((await next.apps.updateCompositor()).version).toBe("2.2.1");
  },
);

it("repairs the floor from the signed replacement even when restarting with the earlier Compositor pin", async () => {
  await using tmp = await NodeFSP.mkdtempDisposable(NodePath.join(NodeOS.tmpdir(), "comp-"));
  const id = "compositor";
  const first = fixture(tmp.path, id, 0, { version: "1.9.5" });
  const { appPath } = await first.apps.install(id);
  const base = NodePath.dirname(appPath!);
  const state = NodePath.join(base, "state.json");
  const outdated = await NodeFSP.readFile(state);
  const floor = NodePath.join(base, "profile-version");
  await fixture(tmp.path, id, 0, { version: "2.2.1" }).apps.updateCompositor();
  // Recreate the disk immediately after publishing the new bundle.
  await NodeFSP.writeFile(state, outdated);
  await NodeFSP.writeFile(floor, "1.9.5");
  const old = fixture(tmp.path, id, 0, { version: "1.9.5" });
  expect(await old.apps.status(id)).toMatchObject({ version: "2.2.1", verified: true });
  expect(await NodeFSP.readFile(floor, "utf8")).toBe("2.2.1");
  await expect(old.apps.install(id)).rejects.toThrow(/changed/);
  await old.apps.remove(id);
  await expect(old.apps.install(id)).rejects.toThrow(/newer version/);
});

it("reports installed Compositor when the floor is unavailable and retries on the next check", async () => {
  await using tmp = await NodeFSP.mkdtempDisposable(NodePath.join(NodeOS.tmpdir(), "comp-"));
  const id = "compositor";
  const { appPath } = await fixture(tmp.path, id, 0, { version: "1.9.5" }).apps.install(id);
  const floor = NodePath.join(NodePath.dirname(appPath!), "profile-version");
  const next = fixture(tmp.path, id, 0, { version: "2.2.1" });
  await next.apps.updateCompositor();
  await NodeFSP.unlink(floor);
  await NodeFSP.mkdir(floor);
  expect(await next.apps.status(id)).toMatchObject({ version: "2.2.1", verified: true });
  await expect(next.apps.remove(id)).rejects.toThrow();
  await NodeFSP.rmdir(floor);
  expect((await next.apps.status(id)).version).toBe("2.2.1");
  expect(await NodeFSP.readFile(floor, "utf8")).toBe("2.2.1");
});

it("requires room for Compositor before starting the download", async () => {
  await using tmp = await NodeFSP.mkdtempDisposable(NodePath.join(NodeOS.tmpdir(), "comp-"));
  const id = "compositor";
  const downloading = vi.fn(async () => {});
  const next = fixture(tmp.path, id, 0, { version: "2.2.1", downloading });
  const fs = await NodeFSP.statfs(tmp.path);
  using space = vi
    .spyOn(NodeFS.promises, "statfs")
    .mockResolvedValueOnce({ ...fs, bavail: 0 } as never);
  await expect(next.apps.install(id)).rejects.toThrow(/40 MB/);
  expect(space).toHaveBeenCalled();
  expect(downloading).not.toHaveBeenCalled();
  downloading.mockRejectedValueOnce(Object.assign(new Error("disk full"), { code: "ENOSPC" }));
  await expect(next.apps.install(id)).rejects.toThrow(/40 MB/);
  expect(downloading).toHaveBeenCalledOnce();
});

it("checks the launch receipt before AppKit registers Compositor", async () => {
  await using tmp = await NodeFSP.mkdtempDisposable(NodePath.join(NodeOS.tmpdir(), "comp-"));
  const id = "compositor";
  await fixture(tmp.path, id, 0, { version: "1.9.5" }).apps.install(id);
  const downloading = vi.fn(async () => {});
  const next = fixture(tmp.path, id, 0, { version: "2.2.1", downloading });
  next.run(false);
  await next.apps.launch(id);
  await expect(next.apps.updateCompositor()).rejects.toThrow(/Quit Compositor/);
  expect(downloading).not.toHaveBeenCalled();
  expect((await next.apps.status(id)).version).toBe("1.9.5");
});

it("leaves a newer Compositor that arrived in Finder during an update alone", async () => {
  await using tmp = await NodeFSP.mkdtempDisposable(NodePath.join(NodeOS.tmpdir(), "comp-"));
  const old = fixture(tmp.path, "compositor", 0, { version: "1.9.5" });
  const installed = await old.apps.install("compositor");
  const plist = NodePath.join(installed.appPath!, "Contents", "Info.plist");
  const newer = (await NodeFSP.readFile(plist, "utf8")).replace("1.9.5", "2.3.0");
  const next = fixture(tmp.path, "compositor", 0, {
    version: "2.2.1",
    downloading: () => NodeFSP.writeFile(plist, newer),
  });
  await expect(next.apps.updateCompositor()).rejects.toThrow(/changed/);
  expect(await NodeFSP.readFile(plist, "utf8")).toBe(newer);
});

describe.each(cases)("$id", (entry) => {
  const { id, preset, key, value, override } = entry;
  it("attaches the tool only to the launched copy and removes it without changing preferences", async () => {
    await using tmp = await NodeFSP.mkdtempDisposable(NodePath.join(NodeOS.tmpdir(), "menu-"));
    const { apps, helper, run, manifest } = fixture(tmp.path, id);
    const tool = manifest.mods.find((mod) => mod.menuBar)!.id;
    await expect(apps.setMod(id, tool, true)).rejects.toThrow(/Install/);
    const installed = await apps.install(id);
    await apps.setMod(id, preset, true);
    await apps.setMod(id, tool, true);
    expect(helper.start).not.toHaveBeenCalled();
    run();
    await apps.launch(id);
    expect(helper.start).toHaveBeenCalledWith(process.pid, installed.appPath);
    const disabled = await apps.setMod(id, tool, false);
    expect(helper.stop).toHaveBeenCalledOnce();
    expect(disabled.enabledMods).toEqual([preset]);
    helper.start.mockRejectedValueOnce(new Error("Tool unavailable"));
    await expect(apps.setMod(id, tool, true)).rejects.toThrow("Tool unavailable");
    expect((await apps.status(id)).enabledMods).toEqual([preset]);
    expect((await apps.setMod(id, tool, true)).enabledMods).toContain(tool);
    await expect(apps.setMod(id, preset, false)).rejects.toThrow(/Quit/);
  });

  it("blocks install and launch when macOS is below the app's minimum", async () => {
    await using tmp = await NodeFSP.mkdtempDisposable(NodePath.join(NodeOS.tmpdir(), "cocoa-"));
    const { apps, launches } = fixture(tmp.path, id, Number.MAX_SAFE_INTEGER);
    expect((await apps.status(id)).supported).toBe(false);
    await expect(apps.install(id)).rejects.toThrow();
    await expect(apps.launch(id)).rejects.toThrow();
    expect(launches).toHaveLength(0);
    expect(await NodeFSP.readdir(tmp.path)).toEqual([]);
  });

  it("matches the recorded release and accepts only the pinned managed copy", async () => {
    const manifest = NATIVE_EXTERNAL_APP_MANIFESTS[id];
    const file = new URL(
      `../../../../agent-native/upstream/mods/${id}/source.json`,
      import.meta.url,
    );
    const source = JSON.parse(await NodeFSP.readFile(file, "utf8"));
    expect(source.upstream[entry.artifact]).toMatchObject({
      url: manifest.urls[0],
      sha256: manifest.sha256,
      bytes: manifest.bytes,
      shortVersion: manifest.version,
      teamId: manifest.teamId,
      executableName: manifest.executableName,
      bundleName: manifest.bundleName,
      bundleId: manifest.bundleId,
      minimumSystemVersion: "26.0",
      architectures: expect.arrayContaining(["arm64"]),
    });
    expect(source.storeMods).toEqual(manifest.mods.map((mod) => mod.id));
    expect(manifest.minDarwinMajor).toBe(25);
    expect(manifest.systemAppNames).toEqual([]);
    expect(manifest.stripCopyMetadataPreserveQuarantine).toBe(true);
    expect(manifest.verifyGatekeeper).toBe(true);
    expect(manifest.normalizeVersion?.("99.0.0")).toBeNull();
  });

  it("applies preferences to the next launch, undoes edits and preserves files on removal", async () => {
    await using tmp = await NodeFSP.mkdtempDisposable(NodePath.join(NodeOS.tmpdir(), "cocoa-"));
    const { apps, launches, manifest } = fixture(tmp.path, id);
    const installed = await apps.install(id);
    expect(installed.verified).toBe(true);
    const home = NodePath.join(installed.profileDir, "home");
    const document = NodePath.join(home, "user document");
    await NodeFSP.writeFile(document, "keep");
    await apps.setMod(id, preset, true);
    const { workspace } = await apps.prepareEdit(id);
    const file = NodePath.join(workspace, "layout.json");
    await NodeFSP.writeFile(file, JSON.stringify({ [key]: override }));
    await apps.launch(id);
    const launch = launches[0]!;
    expect(launch.file).toBe(
      NodePath.join(installed.appPath!, "Contents", "MacOS", manifest.executableName),
    );
    expect(launch.env.HOME).toBe(home);
    expect(launch.env.CFFIXED_USER_HOME).toBe(home);
    if (id === "rustyfiles") expect(launch.env.RF_NOFERRY).toBe("1");
    expect(launch.args).toEqual(expect.arrayContaining([...entry.fixed, installed.profileDir]));
    expect(launch.args.slice(-2)).toEqual([`-${key}`, override]);
    expect(launch.args).not.toContain(value);
    await apps.rollbackEdit(id);
    await apps.launch(id);
    expect(launches[1]!.args.slice(-2)).toEqual([`-${key}`, value]);
    await apps.setMod(id, preset, false);
    await apps.setMod(id, entry.toggle, true);
    await apps.launch(id);
    expect(launches[2]!.args).not.toContain(`-${key}`);
    expect(launches[2]!.args.slice(-2)).toEqual([`-${entry.toggleKey}`, "YES"]);
    await NodeFSP.writeFile(file, JSON.stringify(entry.forbidden));
    await expect(apps.launch(id)).rejects.toThrow(/Unsupported/);
    expect(launches).toHaveLength(3);
    expect((await apps.remove(id)).installed).toBe(false);
    expect(await NodeFSP.readFile(document, "utf8")).toBe("keep");
    expect(await NodeFSP.readFile(file, "utf8")).toBe(JSON.stringify(entry.forbidden));
  });

  it("rejects arbitrary options, inherited launch overrides and linked layouts", async () => {
    await using tmp = await NodeFSP.mkdtempDisposable(NodePath.join(NodeOS.tmpdir(), "cocoa-"));
    const { apps, launches, manifest } = fixture(tmp.path, id);
    const { profileDir, editableWorkspace } = await apps.install(id);
    const { env } = manifest.buildLaunch(profileDir, {
      RF_START: "/unrequested",
      RF_SELFTEST: "1",
      DYLD_INSERT_LIBRARIES: "untrusted",
      HOME: "/personal",
    });
    expect(env.RF_START).toBeUndefined();
    expect(env.RF_SELFTEST).toBeUndefined();
    expect(env.DYLD_INSERT_LIBRARIES).toBeUndefined();
    await expect(apps.launch(id, { localExtensionDirs: [tmp.path] })).rejects.toThrow();
    for (const bad of ['{"__proto__":true}', '{"args":["--state"]}', "[]", "null"]) {
      expect(() => manifest.validateEditableFile?.("layout.json", bad)).toThrow();
    }
    const file = NodePath.join(editableWorkspace, "layout.json");
    const external = NodePath.join(tmp.path, "external.json");
    await NodeFSP.writeFile(external, "{}");
    await NodeFSP.unlink(file);
    await NodeFSP.symlink(external, file);
    await expect(apps.launch(id)).rejects.toThrow();
    expect(launches).toHaveLength(0);
    expect(await NodeFSP.readFile(external, "utf8")).toBe("{}");
  });
});

it.each([
  ["check-import", "compare-environments"],
  ["compare-environments", "check-import"],
] as const)("runs Bruno tools independently with %s first", async (first, second) => {
  await using tmp = await NodeFSP.mkdtempDisposable(NodePath.join(NodeOS.tmpdir(), "bruno-"));
  const { apps, helpers, run, launches, manifest } = fixture(tmp.path, "bruno");
  const installed = await apps.install("bruno");
  expect(manifest.systemAppNames).toEqual([]);
  expect(manifest.normalizeVersion?.("9.9.9")).toBeNull();
  await apps.setMod("bruno", first, true);
  run();
  await apps.launch("bruno");
  expect(launches[0]?.args).toEqual([
    "--user-data-dir=" + NodePath.join(installed.profileDir, "data"),
  ]);
  expect(launches[0]?.env.HOME).toBe(NodePath.join(installed.profileDir, "home"));
  expect(helpers.get(first)?.start).toHaveBeenCalledWith(process.pid, installed.appPath);
  expect(helpers.get(second)?.start).not.toHaveBeenCalled();
  await apps.setMod("bruno", second, true);
  expect(helpers.get(second)?.start).toHaveBeenCalledWith(process.pid, installed.appPath);
  expect((await apps.setMod("bruno", first, false)).enabledMods).toEqual([second]);
  expect(helpers.get(first)?.stop).toHaveBeenCalledOnce();
  expect(helpers.get(second)?.stop).not.toHaveBeenCalled();
  expect((await apps.setMod("bruno", second, false)).enabledMods).toEqual([]);
  await expect(apps.remove("bruno")).rejects.toThrow(/Quit/);
});

it.each([true, false])(
  "keeps draw.io menu tools independent, comparison first %s",
  async (compareFirst) => {
    await using tmp = await NodeFSP.mkdtempDisposable(NodePath.join(NodeOS.tmpdir(), "drawio-"));
    const { apps, helper, comparison, launches, run } = fixture(tmp.path, "drawio");
    const installed = await apps.install("drawio");
    const order = ["compare-revisions", "loose-connectors"];
    if (!compareFirst) order.reverse();
    await apps.setMod("drawio", order[0]!, true);
    run();
    await apps.launch("drawio");
    expect(launches[0]?.args).toEqual([
      "--user-data-dir=" + NodePath.join(installed.profileDir, "data"),
      "--disable-update",
    ]);
    await apps.setMod("drawio", order[1]!, true);
    for (const tool of [helper, comparison])
      expect(tool.start).toHaveBeenCalledWith(process.pid, installed.appPath);
    expect((await apps.setMod("drawio", "loose-connectors", false)).enabledMods).toEqual([
      "compare-revisions",
    ]);
    expect(helper.stop).toHaveBeenCalledOnce();
    expect(comparison.stop).not.toHaveBeenCalled();
    await apps.setMod("drawio", "compare-revisions", false);
    expect(comparison.stop).toHaveBeenCalledOnce();
  },
);
