// @effect-diagnostics nodeBuiltinImport:off -- Unit tests exercise temp directories and mocked dmg/codesign runners.
// @effect-diagnostics globalTimers:off -- Helper pipe tests schedule short delays between stdin chunks.
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeUtil from "node:util";
import { afterEach, describe, expect, it } from "vite-plus/test";
import {
  NATIVE_EXTERNAL_APP_MANIFESTS,
  createNativeExternalApps,
  isNativeExternalAppId,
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
  return {
    execFile: async (file, args) => {
      if (file === "/usr/bin/codesign" && args[0] === "-dv") {
        return {
          stdout: "",
          stderr: `Identifier=${manifest.bundleId}\nTeamIdentifier=${manifest.teamId}\n`,
        };
      }
      if (file === "/usr/bin/ditto") {
        const dest = args[1]!;
        await createFakeBundle(dest, id);
      }
      return { stdout: "", stderr: "" };
    },
    spawn: () => ({ pid: process.pid }),
    fetchImpl: async () => new Response("not mocked", { status: 500 }),
    systemSearchPaths: { zed: [], ghostty: [] },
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
      "Agent Native: Ask assistant about file",
      "Agent Native: Git status",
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

    // Simulate agent prompt edit modifying user.ghostty
    await NodeFSP.writeFile(userConfig, "theme = catppuccin-mocha\nbackground-opacity = 0.92\n");

    const restored = await apps.rollbackEdit("ghostty");
    expect(restored.canRollbackEdit).toBe(false);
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

  it("retains helper for edited tasks in double-quoted profile paths and keeps deleted managed tasks deleted until re-enable", async () => {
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
    // Delete Git status and edit selection task.
    const modifiedTasks = initialTasks
      .filter((t) => !String(t.label).includes("Git status"))
      .map((t) =>
        String(t.label).includes("Ask assistant about selection") ? { ...t, reveal: "silent" } : t,
      );
    await NodeFSP.writeFile(tasksPath, `${JSON.stringify(modifiedTasks, null, 2)}\n`);

    // Unrelated mod toggles and prepareEdit must NOT re-add the deleted Git status task.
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

    // Explicitly re-enabling agent-tasks restores deleted managed tasks while still preserving the edited selection task.
    await apps.setMod("zed", "agent-tasks", true);
    const afterReenable = JSON.parse(await NodeFSP.readFile(tasksPath, "utf8")) as Array<
      Record<string, unknown>
    >;
    expect(afterReenable.some((t) => String(t.label).includes("Git status"))).toBe(true);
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
    const fileTask = tasks.find((t) => t.label.includes("about file"))!;
    expect(selectionTask.command).toBe("/bin/sh");
    expect(fileTask.command).toBe("/bin/sh");
    expect(selectionTask.args[0]).toBe(
      NodePath.join(apps.profileDir("zed"), "bin", "an-zed-handoff.sh"),
    );
    expect(fileTask.args[0]).toBe(
      NodePath.join(apps.profileDir("zed"), "bin", "an-zed-handoff.sh"),
    );

    const minimalEnv: NodeJS.ProcessEnv = {
      PATH: "/usr/bin:/bin",
      ZED_FILE: "src/app.ts",
      ZED_ROW: "42",
      ZED_WORKTREE_ROOT: trickyRoot,
      ZED_SELECTED_TEXT: "const x = 1;",
    };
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
});
