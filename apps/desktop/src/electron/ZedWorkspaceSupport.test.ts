// @effect-diagnostics nodeBuiltinImport:off -- Unit tests exercise workspace parsing and isolated profile files.
import * as NodeChildProcess from "node:child_process";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";
import * as NodeUtil from "node:util";
import { afterEach, describe, expect, it } from "vite-plus/test";
import {
  createNativeExternalApps,
  NATIVE_EXTERNAL_APP_MANIFESTS,
  type NativeExternalRunner,
} from "./NativeExternalApp.ts";
import {
  parseCodeWorkspaceFile,
  ZED_OPEN_WORKSPACE_KEYSTROKE,
  ZED_OPEN_WORKSPACE_MOD_ID,
  ZED_OPEN_WORKSPACE_TASK_LABEL,
  zedWorkspaceScriptPath,
} from "./ZedWorkspaceSupport.ts";

const execFileAsync = NodeUtil.promisify(NodeChildProcess.execFile);
const tempDirs: string[] = [];

async function makeTempDir() {
  const dir = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "an-zed-workspace-test-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  await Promise.all(
    tempDirs.splice(0).map((dir) => NodeFSP.rm(dir, { recursive: true, force: true })),
  );
});

function makeZedRunner(
  spawned?: Array<{ file: string; args: readonly string[]; env: NodeJS.ProcessEnv }>,
): NativeExternalRunner {
  const manifest = NATIVE_EXTERNAL_APP_MANIFESTS.zed;
  return {
    startupCheckMs: 5,
    systemSearchPaths: { zed: [] },
    execFile: async (file, args) => {
      if (file === "/usr/bin/codesign" && args[0] === "-dv") {
        return {
          stdout: "",
          stderr: `Identifier=${manifest.bundleId}\nTeamIdentifier=${manifest.teamId}\n`,
        };
      }
      if (file === "/usr/bin/codesign" && args[0] === "--verify") {
        return { stdout: "", stderr: "" };
      }
      return { stdout: "", stderr: "" };
    },
    spawn: (file, args, env) => {
      spawned?.push({ file, args, env });
      return { pid: process.pid, exitCode: null, signalCode: null };
    },
    fetchImpl: async () => new Response(null, { status: 404 }),
  };
}

async function seedManagedZedApp(root: string): Promise<string> {
  const appPath = NodePath.join(root, "zed", "Zed.app");
  const macosDir = NodePath.join(appPath, "Contents", "MacOS");
  await NodeFSP.mkdir(macosDir, { recursive: true });
  await NodeFSP.writeFile(
    NodePath.join(appPath, "Contents", "Info.plist"),
    `<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
  <key>CFBundleIdentifier</key><string>dev.zed.Zed</string>
  <key>CFBundleShortVersionString</key><string>1.33.0</string>
</dict></plist>`,
  );
  await NodeFSP.writeFile(NodePath.join(macosDir, "zed"), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
  await NodeFSP.writeFile(NodePath.join(macosDir, "cli"), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
  return appPath;
}

describe("parseCodeWorkspaceFile", () => {
  it("parses JSONC .code-workspace files, resolves relative/file/home paths, deduplicates and skips remotes/missing", async () => {
    const dir = await makeTempDir();
    const apiDir = NodePath.join(dir, "packages", "api");
    const webDir = NodePath.join(dir, "packages", "web");
    const sharedDir = NodePath.join(dir, "shared");
    const homeRepo = NodePath.join(dir, "fake-home", "cli-tools");
    const notADir = NodePath.join(dir, "README.md");
    await Promise.all([
      NodeFSP.mkdir(apiDir, { recursive: true }),
      NodeFSP.mkdir(webDir, { recursive: true }),
      NodeFSP.mkdir(sharedDir, { recursive: true }),
      NodeFSP.mkdir(homeRepo, { recursive: true }),
      NodeFSP.writeFile(notADir, "# docs\n"),
    ]);

    const workspaceFile = NodePath.join(dir, "packages", "northwind.code-workspace");
    const raw = `\uFEFF{
      // Multi-root VS Code workspace with comments and trailing commas
      "folders": [
        { "name": "API", "path": "./api" },
        /* duplicate relative path */
        { "path": "api" },
        { "uri": ${JSON.stringify(NodeURL.pathToFileURL(webDir).href)} },
        { "path": "../shared", },
        { "path": "~/cli-tools" },
        { "uri": "vscode-remote://ssh-remote+prod/srv/app" },
        { "path": "./does-not-exist" },
        { "path": "../README.md" },
      ],
      "settings": { "editor.formatOnSave": true },
      "tasks": { "version": "2.0.0", "tasks": [] },
    }`;

    const parsed = parseCodeWorkspaceFile(raw, workspaceFile, {
      homedir: NodePath.join(dir, "fake-home"),
    });

    expect(parsed.workspaceName).toBe("northwind.code-workspace");
    expect(parsed.folders).toEqual([apiDir, webDir, sharedDir, homeRepo]);
    expect(parsed.skippedRemote).toEqual(["vscode-remote://ssh-remote+prod/srv/app"]);
    expect(parsed.skippedMissing).toEqual([
      NodePath.join(dir, "packages", "does-not-exist"),
      notADir,
    ]);
  });

  it("rejects invalid JSON or files without a folders array", () => {
    expect(() => parseCodeWorkspaceFile("{ broken", "/tmp/bad.code-workspace")).toThrow(
      /valid JSON\/JSONC/i,
    );
    expect(() =>
      parseCodeWorkspaceFile('{"settings": {}}', "/tmp/no-folders.code-workspace"),
    ).toThrow(/folders/i);
  });
});

describe("Zed open-workspace mod lifecycle and helper script", () => {
  it("installs tasks, keymap and executable helper, coexists with agent-tasks, and reverts cleanly", async () => {
    const root = await makeTempDir();
    const apps = createNativeExternalApps(root, true, makeZedRunner());
    const profileDir = apps.profileDir("zed");
    const configDir = NodePath.join(profileDir, "config");
    const tasksPath = NodePath.join(configDir, "tasks.json");
    const keymapPath = NodePath.join(configDir, "keymap.json");
    const helperPath = zedWorkspaceScriptPath(profileDir);

    await NodeFSP.mkdir(configDir, { recursive: true });
    await NodeFSP.writeFile(
      tasksPath,
      '// User tasks\n[\n  { "label": "User build", "command": "pnpm", "args": ["build"] }\n]\n',
    );
    await NodeFSP.writeFile(
      keymapPath,
      '// User keymap\n[\n  { "bindings": { "cmd-k cmd-b": "workspace::ToggleLeftDock" } }\n]\n',
    );

    const enabled = await apps.setMod("zed", ZED_OPEN_WORKSPACE_MOD_ID, true);
    expect(enabled.enabledMods).toEqual([ZED_OPEN_WORKSPACE_MOD_ID]);

    const helperStat = await NodeFSP.stat(helperPath);
    expect(helperStat.isFile()).toBe(true);
    expect(helperStat.mode & 0o100).toBe(0o100);

    const tasksAfterEnable = JSON.parse(
      (await NodeFSP.readFile(tasksPath, "utf8")).replace(/^\/\/.*\n/, ""),
    ) as Array<{ label: string; args?: string[] }>;
    expect(tasksAfterEnable.map((t) => t.label)).toEqual([
      "User build",
      ZED_OPEN_WORKSPACE_TASK_LABEL,
    ]);
    expect(tasksAfterEnable[1]?.args).toEqual([helperPath]);

    const keymapRawAfterEnable = await NodeFSP.readFile(keymapPath, "utf8");
    expect(keymapRawAfterEnable).toContain("// User keymap");
    const keymapAfterEnable = JSON.parse(keymapRawAfterEnable.replace(/^\/\/.*\n/, "")) as Array<{
      bindings: Record<string, unknown>;
    }>;
    expect(keymapAfterEnable).toHaveLength(2);
    expect(keymapAfterEnable[1]?.bindings[ZED_OPEN_WORKSPACE_KEYSTROKE]).toEqual([
      "task::Spawn",
      { task_name: ZED_OPEN_WORKSPACE_TASK_LABEL },
    ]);

    // Enable sibling agent-tasks mod alongside open-workspace
    await apps.setMod("zed", "agent-tasks", true);
    const tasksBoth = JSON.parse(
      (await NodeFSP.readFile(tasksPath, "utf8")).replace(/^\/\/.*\n/, ""),
    ) as Array<{ label: string }>;
    expect(tasksBoth.map((t) => t.label)).toContain("Agent Native: Ask assistant about selection");
    expect(tasksBoth.map((t) => t.label)).toContain(ZED_OPEN_WORKSPACE_TASK_LABEL);

    // Disabling open-workspace keeps agent-tasks, user tasks, user keybindings and comments intact
    await apps.setMod("zed", ZED_OPEN_WORKSPACE_MOD_ID, false);
    const tasksAfterDisable = JSON.parse(
      (await NodeFSP.readFile(tasksPath, "utf8")).replace(/^\/\/.*\n/, ""),
    ) as Array<{ label: string }>;
    expect(tasksAfterDisable.map((t) => t.label)).not.toContain(ZED_OPEN_WORKSPACE_TASK_LABEL);
    expect(tasksAfterDisable.map((t) => t.label)).toContain("User build");
    expect(tasksAfterDisable.map((t) => t.label)).toContain(
      "Agent Native: Ask assistant about selection",
    );

    const keymapRawAfterDisable = await NodeFSP.readFile(keymapPath, "utf8");
    expect(keymapRawAfterDisable).toContain("// User keymap");
    const keymapAfterDisable = JSON.parse(keymapRawAfterDisable.replace(/^\/\/.*\n/, "")) as Array<{
      bindings: Record<string, unknown>;
    }>;
    expect(keymapAfterDisable).toEqual([
      { bindings: { "cmd-k cmd-b": "workspace::ToggleLeftDock" } },
    ]);
    await expect(NodeFSP.stat(helperPath)).rejects.toThrow();
  });

  it("removes created keymap.json and tasks.json completely on disable when no user file existed", async () => {
    const root = await makeTempDir();
    const apps = createNativeExternalApps(root, true, makeZedRunner());
    const configDir = NodePath.join(apps.profileDir("zed"), "config");

    await apps.setMod("zed", ZED_OPEN_WORKSPACE_MOD_ID, true);
    expect((await NodeFSP.stat(NodePath.join(configDir, "tasks.json"))).isFile()).toBe(true);
    expect((await NodeFSP.stat(NodePath.join(configDir, "keymap.json"))).isFile()).toBe(true);

    await apps.setMod("zed", ZED_OPEN_WORKSPACE_MOD_ID, false);
    await expect(NodeFSP.stat(NodePath.join(configDir, "tasks.json"))).rejects.toThrow();
    await expect(NodeFSP.stat(NodePath.join(configDir, "keymap.json"))).rejects.toThrow();
  });

  it("executes the generated helper in --dry-run mode for explicit and $ZED_FILE workspaces and passes AGENT_NATIVE_ZED_APP on launch", async () => {
    const root = await makeTempDir();
    const spawned: Array<{ file: string; args: readonly string[]; env: NodeJS.ProcessEnv }> = [];
    const apps = createNativeExternalApps(root, true, makeZedRunner(spawned));
    const managedApp = await seedManagedZedApp(root);
    await apps.setMod("zed", ZED_OPEN_WORKSPACE_MOD_ID, true);
    await apps.launch("zed");

    expect(spawned).toHaveLength(1);
    expect(spawned[0]?.env.AGENT_NATIVE_ZED_APP).toBe(managedApp);

    const fixtureDir = await makeTempDir();
    const apiDir = NodePath.join(fixtureDir, "api");
    const webDir = NodePath.join(fixtureDir, "web");
    const sharedDir = NodePath.join(fixtureDir, "shared");
    await Promise.all([NodeFSP.mkdir(apiDir), NodeFSP.mkdir(webDir), NodeFSP.mkdir(sharedDir)]);
    const workspaceFile = NodePath.join(fixtureDir, "northwind.code-workspace");
    await NodeFSP.writeFile(
      workspaceFile,
      `{
        // Synthetic test workspace
        "folders": [
          { "path": "./api" },
          { "path": "./web" },
          { "path": "./shared", },
          { "uri": "vscode-remote://ssh-remote+box/app" }
        ],
        "settings": { "editor.tabSize": 2 }
      }`,
    );

    const helperPath = zedWorkspaceScriptPath(apps.profileDir("zed"));
    const { stdout } = await execFileAsync("/bin/sh", [helperPath, "--dry-run", workspaceFile], {
      env: { ...process.env, AGENT_NATIVE_NODE_BIN: process.execPath },
    });
    const result = JSON.parse(stdout) as {
      workspaceName: string;
      folders: string[];
      skippedRemote: string[];
      zedApp: string;
      zedCli: string;
      args: string[];
    };
    const realManagedApp = await NodeFSP.realpath(managedApp);
    expect(result.workspaceName).toBe("northwind.code-workspace");
    expect(result.folders).toEqual([apiDir, webDir, sharedDir]);
    expect(result.skippedRemote).toEqual(["vscode-remote://ssh-remote+box/app"]);
    expect(result.zedApp).toBe(realManagedApp);
    expect(result.zedCli).toBe(NodePath.join(realManagedApp, "Contents", "MacOS", "cli"));
    expect(result.args).toEqual([
      "--zed",
      realManagedApp,
      "--user-data-dir",
      await NodeFSP.realpath(apps.profileDir("zed")),
      "--new",
      apiDir,
      webDir,
      sharedDir,
    ]);

    // Also verifies zero-arg auto-open when ZED_FILE is the .code-workspace file and --add flag works
    const viaEnv = await execFileAsync("/bin/sh", [helperPath, "--dry-run", "--add"], {
      env: {
        ...process.env,
        AGENT_NATIVE_NODE_BIN: process.execPath,
        ZED_FILE: workspaceFile,
      },
    });
    const envResult = JSON.parse(viaEnv.stdout) as { args: string[] };
    expect(envResult.args).toContain("--add");
    expect(envResult.args.slice(-3)).toEqual([apiDir, webDir, sharedDir]);
  });

  it("refuses to overwrite invalid keymap.json without mutating tasks.json when toggling open-workspace", async () => {
    const root = await makeTempDir();
    const apps = createNativeExternalApps(root, true, makeZedRunner());
    const configDir = NodePath.join(apps.profileDir("zed"), "config");
    await NodeFSP.mkdir(configDir, { recursive: true });
    await NodeFSP.writeFile(NodePath.join(configDir, "keymap.json"), "{ invalid");

    await expect(apps.setMod("zed", ZED_OPEN_WORKSPACE_MOD_ID, true)).rejects.toThrow(
      /invalid JSON/i,
    );
    expect(await NodeFSP.readFile(NodePath.join(configDir, "keymap.json"), "utf8")).toBe(
      "{ invalid",
    );
    await expect(NodeFSP.stat(NodePath.join(configDir, "tasks.json"))).rejects.toThrow();
  });
});
