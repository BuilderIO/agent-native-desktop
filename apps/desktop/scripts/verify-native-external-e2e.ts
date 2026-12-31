#!/usr/bin/env node
// Manifest-driven external native Store app verifier; CLI-only by default, GUI requires --gui on an isolated host.
// Runs children with minimal synthetic env (never process.env). Example: env -i node apps/desktop/scripts/verify-native-external-e2e.ts --app all --evidence-dir <dir>
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";
import * as NodeUtil from "node:util";
import {
  NATIVE_EXTERNAL_APP_MANIFESTS,
  createNativeExternalApps,
  isNativeExternalAppId,
  type NativeExternalAppId,
} from "../src/electron/NativeExternalApp.ts";

const execFileAsync = NodeUtil.promisify(NodeChildProcess.execFile);

const MINIMAL_PATH = [
  NodePath.dirname(process.execPath),
  "/opt/homebrew/bin",
  "/usr/local/bin",
  "/usr/bin",
  "/bin",
  "/usr/sbin",
  "/sbin",
].join(":");

const ALLOWED_SPAWN_XDG_KEYS = [
  "XDG_CONFIG_HOME",
  "XDG_DATA_HOME",
  "XDG_STATE_HOME",
  "XDG_CACHE_HOME",
] as const;

interface StepEvidence {
  readonly step: string;
  readonly ok: boolean;
  readonly detail: Record<string, unknown>;
}

function buildMinimalSyntheticEnv(
  syntheticHome: string,
  syntheticTmp: string,
  extra: Record<string, string> = {},
): NodeJS.ProcessEnv {
  return {
    HOME: syntheticHome,
    CFFIXED_USER_HOME: syntheticHome,
    TMPDIR: syntheticTmp,
    PATH: MINIMAL_PATH,
    LANG: "en_US.UTF-8",
    ...extra,
  };
}

function syntheticGlobalPaths(syntheticHome: string): readonly string[] {
  return [
    NodePath.join(syntheticHome, ".config", "zed"),
    NodePath.join(syntheticHome, "Library", "Application Support", "Zed"),
    NodePath.join(syntheticHome, ".config", "ghostty"),
    NodePath.join(syntheticHome, "Library", "Application Support", "com.mitchellh.ghostty"),
  ];
}

async function assertSyntheticHomeClean(syntheticHome: string): Promise<void> {
  for (const target of syntheticGlobalPaths(syntheticHome)) {
    const exists = await NodeFSP.stat(target).then(
      () => true,
      () => false,
    );
    if (exists) {
      throw new Error(`Global app path was unexpectedly created inside synthetic HOME: ${target}`);
    }
  }
}

async function stopOwnedPid(pid: number | undefined): Promise<void> {
  if (!pid || pid <= 0) return;
  try {
    process.kill(pid, "SIGTERM");
  } catch {
    return;
  }
  const deadline = Date.now() + 5_000;
  while (Date.now() < deadline) {
    try {
      process.kill(pid, 0);
      await new Promise((resolve) => setTimeout(resolve, 150));
    } catch {
      return;
    }
  }
  try {
    process.kill(pid, "SIGKILL");
  } catch {
    // Already exited.
  }
}

async function waitForRunningCommand(
  pid: number,
  expectedSubstring: string,
  env: NodeJS.ProcessEnv,
): Promise<string> {
  const deadline = Date.now() + 8_000;
  let lastCmd = "";
  while (Date.now() < deadline) {
    const { stdout } = await execFileAsync("/bin/ps", ["-p", String(pid), "-o", "command="], {
      env,
    }).catch(() => ({ stdout: "" }));
    lastCmd = stdout.trim();
    if (lastCmd.includes(expectedSubstring)) return lastCmd;
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new Error(`Process ${pid} did not match isolated profile (${lastCmd || "exited"}).`);
}

async function readGhosttyResolvedConfig(
  execPath: string,
  profileDir: string,
  syntheticHome: string,
  syntheticTmp: string,
): Promise<string> {
  const configPath = NodePath.join(profileDir, "config.ghostty");
  await execFileAsync(execPath, ["+validate-config", `--config-file=${configPath}`], {
    env: buildMinimalSyntheticEnv(syntheticHome, syntheticTmp),
    timeout: 30_000,
  });
  // +show-config rejects --config-file, so include the profile from a scratch XDG default file.
  const showXdg = NodePath.join(syntheticTmp, "show-config-xdg");
  await NodeFSP.mkdir(NodePath.join(showXdg, "ghostty"), { recursive: true, mode: 0o700 });
  await NodeFSP.writeFile(
    NodePath.join(showXdg, "ghostty", "config.ghostty"),
    `config-file = ${configPath}\n`,
  );
  const { stdout } = await execFileAsync(execPath, ["+show-config", "--no-pager"], {
    env: buildMinimalSyntheticEnv(syntheticHome, syntheticTmp, {
      XDG_CONFIG_HOME: showXdg,
      XDG_DATA_HOME: NodePath.join(profileDir, "data"),
      XDG_STATE_HOME: NodePath.join(profileDir, "state"),
      XDG_CACHE_HOME: NodePath.join(profileDir, "cache"),
    }),
    maxBuffer: 4 * 1024 * 1024,
    timeout: 30_000,
  });
  return stdout;
}

async function verifyApp(
  id: NativeExternalAppId,
  evidenceRoot: string,
  gui: boolean,
): Promise<{
  readonly id: NativeExternalAppId;
  readonly ok: boolean;
  readonly steps: readonly StepEvidence[];
}> {
  const manifest = NATIVE_EXTERNAL_APP_MANIFESTS[id];
  const appEvidenceDir = NodePath.join(evidenceRoot, id);
  await NodeFSP.mkdir(appEvidenceDir, { recursive: true, mode: 0o700 });

  // Chromium on macOS cannot always issue sandbox extensions for a bundle inside $TMPDIR.
  const scratch =
    id === "brave" ? NodePath.join(NodeOS.homedir(), "Library", "Caches") : NodeOS.tmpdir();
  const workRoot = await NodeFSP.mkdtemp(
    NodePath.join(scratch, id === "brave" ? "an-" : `an-native-e2e-${id}-`),
  );
  const syntheticHome =
    id === "brave"
      ? await NodeFSP.mkdtemp("/private/tmp/an-b-")
      : NodePath.join(workRoot, "synthetic-home");
  const syntheticTmp = NodePath.join(workRoot, "synthetic-tmp");
  await Promise.all([
    NodeFSP.mkdir(syntheticHome, { recursive: true, mode: 0o700 }),
    NodeFSP.mkdir(syntheticTmp, { recursive: true, mode: 0o700 }),
  ]);

  const minimalEnv = buildMinimalSyntheticEnv(syntheticHome, syntheticTmp);
  const spawnedPids: number[] = [];
  const steps: StepEvidence[] = [];

  const apps = createNativeExternalApps(
    workRoot,
    // oxlint-disable-next-line t3code/no-global-process-runtime -- Standalone CLI verifier script runs outside Effect runtime.
    NodeOS.platform() === "darwin" && NodeOS.arch() === "arm64",
    {
      execFile: (file, args) =>
        execFileAsync(file, [...args], {
          env: minimalEnv,
          maxBuffer: 4 * 1024 * 1024,
          timeout: 120_000,
        }),
      spawn: (file, args, env) => {
        const extra: Record<string, string> = {};
        for (const key of ALLOWED_SPAWN_XDG_KEYS) {
          const val = env[key];
          if (typeof val === "string") extra[key] = val;
        }
        if (id === "blood-browser") {
          if (!env.BLOOD_STORE_PROFILE || env.BLOOD_STORE_MODS === undefined)
            throw new Error("Blood Browser needs its managed offline profile.");
          extra.BLOOD_STORE_PROFILE = env.BLOOD_STORE_PROFILE;
          extra.BLOOD_STORE_MODS = env.BLOOD_STORE_MODS;
        }
        const child = NodeChildProcess.spawn(file, [...args], {
          detached: true,
          stdio: "ignore",
          env: buildMinimalSyntheticEnv(syntheticHome, syntheticTmp, extra),
        });
        // Keep the verifier alive through the unreferenced launch timer and owned-PID cleanup.
        if (child.pid) spawnedPids.push(child.pid);
        return child;
      },
      fetchImpl: fetch,
      systemSearchPaths: { [id]: [] },
    },
  );

  try {
    // 1. Real install (pinned DMG + SHA-256 + codesign verification into disposable root).
    const installed = await apps.install(id);
    if (!installed.installed || !installed.verified || installed.teamId !== manifest.teamId) {
      throw new Error(`${manifest.name} failed verified install: ${JSON.stringify(installed)}`);
    }
    steps.push({
      step: "install",
      ok: true,
      detail: {
        source: installed.source,
        version: installed.version,
        verified: installed.verified,
        teamId: installed.teamId,
      },
    });

    const profileDir = apps.profileDir(id);
    const execPath = NodePath.join(
      installed.appPath!,
      "Contents",
      "MacOS",
      manifest.executableName,
    );

    // 2. Real GUI open only when explicit --gui is passed on an isolated QA host.
    if (gui) {
      const opened = await apps.launch(id);
      const firstPid = spawnedPids.at(-1);
      const firstCmd = firstPid
        ? await waitForRunningCommand(firstPid, profileDir, minimalEnv)
        : "";
      steps.push({
        step: "open_stock",
        ok: opened.running && Boolean(firstCmd),
        detail: { pid: firstPid ?? null, command: firstCmd },
      });
      await stopOwnedPid(firstPid);
    }

    // 3. Apply starter mods + observe real workflow & settings effects.
    const modIds = manifest.mods.map((mod) => mod.id);
    for (const modId of modIds) {
      await apps.setMod(id, modId, true);
    }
    const afterMods = await apps.status(id);
    if (afterMods.enabledMods.length !== modIds.length) {
      throw new Error(
        `Expected ${modIds.length} mods enabled, got ${afterMods.enabledMods.length}`,
      );
    }

    if (id === "blood-browser") {
      const verifyLayout = async (expected: string, selector: string) => {
        const { enabledMods } = await apps.status(id);
        const { args, env } = manifest.buildLaunch(profileDir, minimalEnv, undefined, enabledMods);
        const data = NodePath.join(profileDir, "data");
        if (env.BLOOD_STORE_PROFILE !== data || env.BLOOD_STORE_MODS !== expected) {
          throw new Error("Incorrect Blood Browser launch profile or layout order.");
        }
        if (gui) {
          const { _electron } = await import("playwright-core");
          const desktop = await _electron.launch({
            executablePath: execPath,
            args: [...args],
            env: {
              HOME: profileDir,
              CFFIXED_USER_HOME: profileDir,
              TMPDIR: syntheticTmp,
              PATH: MINIMAL_PATH,
              BLOOD_STORE_PROFILE: data,
              BLOOD_STORE_MODS: expected,
            },
            timeout: 20_000,
          });
          try {
            const page = await desktop.firstWindow({ timeout: 10_000 });
            page.setDefaultTimeout(10_000);
            await page.locator("#safety").filter({ hasText: "Offline edition" }).waitFor();
            await page.locator(selector).waitFor();
            await page
              .locator(".blood-paper img")
              .first()
              .evaluate(async (img: HTMLImageElement) => {
                await img.decode();
                if (!img.naturalWidth || !img.src.startsWith("data:image/png;base64,")) {
                  throw new Error("Expected an image rendered by Blood.");
                }
              });
          } finally {
            await desktop.close();
          }
        }
        steps.push({ step: "verify_layout", ok: true, detail: { enabledMods, gui } });
      };
      await verifyLayout("chrome,arc-sidebar", ".a-frame");
      await apps.setMod(id, "arc-sidebar", false);
      await verifyLayout("chrome", ".cc-shell");
      await apps.setMod(id, "chrome", false);
      await verifyLayout("", ".guide-shell");
    } else if (id === "zen" || id === "brave") {
      const layout = NodePath.join(afterMods.editableWorkspace, "layout.json");
      const readLayout = () =>
        NodeFS.existsSync(layout) ? NodeFSP.readFile(layout, "utf8") : undefined;
      const original = await readLayout();
      const session = await apps.prepareEdit(id);
      if (session.workspace !== NodePath.join(workRoot, id, "layout"))
        throw new Error("Expected a separate layout workspace.");
      const edit = id === "zen" ? { sidebarMaxWidth: 327 } : { showHomeButton: true };
      await NodeFSP.writeFile(layout, JSON.stringify(edit));
      const reapply = modIds[0]!;
      await apps.setMod(id, reapply, true);
      const hasEdit = async () => {
        if (id === "zen") {
          const prefs = await NodeFSP.readFile(
            NodePath.join(profileDir, "zen-profile/user.js"),
            "utf8",
          );
          return prefs.includes('user_pref("zen.view.sidebar-expanded.max-width", 327);');
        }
        const prefs = JSON.parse(
          await NodeFSP.readFile(
            NodePath.join(profileDir, "user-data/Default/Preferences"),
            "utf8",
          ),
        );
        return prefs.browser?.show_home_button === true;
      };
      if (!(await hasEdit())) throw new Error("Layout edit did not reach the isolated browser.");
      const { args, env } = manifest.buildLaunch(profileDir, minimalEnv);
      const page = NodePath.join(workRoot, "fixture.html");
      await NodeFSP.writeFile(
        page,
        "<!doctype html><title>QA</title><h1>Agent-Native browser check</h1>",
      );
      for (const phase of ["edited", "restored"] as const) {
        if (phase === "restored") {
          await apps.rollbackEdit(id);
          if ((await hasEdit()) || (await readLayout()) !== original)
            throw new Error("Undo did not restore layout.");
        }
        const photo = NodePath.join(appEvidenceDir, phase + ".png");
        const url = NodeURL.pathToFileURL(page).href;
        if (id === "zen") {
          await execFileAsync(execPath, [...args, "--headless", "--screenshot", photo, url], {
            env,
            timeout: 45000,
            killSignal: "SIGKILL",
          });
        } else {
          const { chromium } = await import("playwright-core");
          const rootFlag = args.find((arg) => arg.startsWith("--user-data-dir="));
          if (!rootFlag) throw new Error("Missing test profile");
          // Sparkle asks about automatic updates on the second launch, even headless.
          // Keep the preference process-local. Playwright rejects the separate NO argument.
          const wrapper = NodePath.join(workRoot, "launch-brave");
          await NodeFSP.writeFile(
            wrapper,
            '#!/bin/sh\nexec "$QA_BRAVE" -SUEnableAutomaticChecks NO "$@"\n',
            { mode: 0o700 },
          );
          const context = await chromium.launchPersistentContext(
            rootFlag.slice("--user-data-dir=".length),
            {
              executablePath: wrapper,
              // Chromium counts the Cocoa preference value as a startup target.
              ignoreDefaultArgs: ["about:blank"],
              chromiumSandbox: true,
              headless: true,
              args: [...args.filter((arg) => arg !== rootFlag), "--disable-gpu"],
              // Keep Chromium IPC socket paths short.
              env: {
                ...env,
                QA_BRAVE: execPath,
                TMPDIR: NodeOS.tmpdir(),
                USER: NodeOS.userInfo().username,
                LOGNAME: NodeOS.userInfo().username,
              },
              timeout: 30000,
            },
          );
          try {
            const tab = await context.newPage();
            await tab.goto(url);
            await tab.getByRole("heading", { name: "Agent-Native browser check" }).waitFor();
            await tab.screenshot({ path: photo });
          } finally {
            await context.close();
          }
        }
        const rendered = (await NodeFSP.stat(photo)).size > 1024;
        steps.push({
          step: "headless_" + phase,
          ok: rendered,
          detail: { enabledMods: afterMods.enabledMods },
        });
      }
    } else if (id === "ghostty") {
      const resolvedMods = await readGhosttyResolvedConfig(
        execPath,
        profileDir,
        syntheticHome,
        syntheticTmp,
      );
      await NodeFSP.writeFile(
        NodePath.join(appEvidenceDir, "ghostty-show-config-mods.txt"),
        resolvedMods,
      );
      for (const expected of [
        "macos-option-as-alt = true",
        "window-padding-x = 14",
        "background-opacity = 0.96",
        "write_scrollback_file",
      ]) {
        if (!resolvedMods.includes(expected)) {
          throw new Error(`Ghostty +show-config missing expected mod effect: ${expected}`);
        }
      }
      const helper = NodePath.join(profileDir, "bin", "an-ghostty-handoff.sh");
      const { stdout: handoffOut } = await execFileAsync(
        "/bin/sh",
        ["-c", 'printf "synthetic build error line 42\\n" | "$1" "synthetic-e2e"', "--", helper],
        { env: minimalEnv, cwd: workRoot },
      );
      const handoffLog = await NodeFSP.readFile(
        NodePath.join(profileDir, "assistant-requests.jsonl"),
        "utf8",
      );
      await NodeFSP.writeFile(
        NodePath.join(appEvidenceDir, "assistant-requests.jsonl"),
        handoffLog,
      );
      steps.push({
        step: "starter_mods_and_workflow",
        ok: handoffLog.includes("synthetic build error line 42"),
        detail: { enabledMods: afterMods.enabledMods, handoffOut: handoffOut.trim() },
      });
    } else {
      const settingsPath = NodePath.join(profileDir, "config", "settings.json");
      const tasksPath = NodePath.join(profileDir, "config", "tasks.json");
      const settingsRaw = await NodeFSP.readFile(settingsPath, "utf8");
      const tasksRaw = await NodeFSP.readFile(tasksPath, "utf8");
      await NodeFSP.writeFile(NodePath.join(appEvidenceDir, "zed-settings-mods.json"), settingsRaw);
      await NodeFSP.writeFile(NodePath.join(appEvidenceDir, "zed-tasks-mods.json"), tasksRaw);
      const helper = NodePath.join(profileDir, "bin", "an-zed-handoff.sh");
      const { stdout: handoffOut } = await execFileAsync(helper, ["selection"], {
        env: buildMinimalSyntheticEnv(syntheticHome, syntheticTmp, {
          ZED_WORKTREE_ROOT: workRoot,
          ZED_FILE: NodePath.join(workRoot, "sample.ts"),
          ZED_ROW: "12",
          ZED_SELECTED_TEXT: "const answer = 42;",
        }),
        cwd: workRoot,
      });
      const handoffLog = await NodeFSP.readFile(
        NodePath.join(profileDir, "assistant-requests.jsonl"),
        "utf8",
      );
      await NodeFSP.writeFile(
        NodePath.join(appEvidenceDir, "assistant-requests.jsonl"),
        handoffLog,
      );
      steps.push({
        step: "starter_mods_and_workflow",
        ok:
          settingsRaw.includes('"show": "never"') &&
          tasksRaw.includes("Agent Native: Ask assistant about selection") &&
          handoffLog.includes("const answer = 42;"),
        detail: { enabledMods: afterMods.enabledMods, handoffOut: handoffOut.trim() },
      });
    }

    if (id === "zed" || id === "ghostty") {
      // 4. Prompt edit snapshot + visible settings edit + observe change + undo (rollback).
      const editSession = await apps.prepareEdit(id);
      if (!editSession.status.canRollbackEdit) {
        throw new Error(`${manifest.name} prepareEdit did not enable rollback.`);
      }

      if (id === "ghostty") {
        const userFile = NodePath.join(profileDir, "user.ghostty");
        await NodeFSP.appendFile(userFile, "\nfont-size = 17\nwindow-padding-x = 24\n", "utf8");
        const resolvedEdited = await readGhosttyResolvedConfig(
          execPath,
          profileDir,
          syntheticHome,
          syntheticTmp,
        );
        await NodeFSP.writeFile(
          NodePath.join(appEvidenceDir, "ghostty-show-config-edited.txt"),
          resolvedEdited,
        );
        if (
          !resolvedEdited.includes("font-size = 17") ||
          !resolvedEdited.includes("window-padding-x = 24")
        ) {
          throw new Error(
            "Ghostty edited user.ghostty did not take visible effect in +show-config.",
          );
        }
        const rolledBack = await apps.rollbackEdit(id);
        const resolvedRestored = await readGhosttyResolvedConfig(
          execPath,
          profileDir,
          syntheticHome,
          syntheticTmp,
        );
        await NodeFSP.writeFile(
          NodePath.join(appEvidenceDir, "ghostty-show-config-restored.txt"),
          resolvedRestored,
        );
        if (rolledBack.canRollbackEdit || resolvedRestored.includes("window-padding-x = 24")) {
          throw new Error("Ghostty rollbackEdit failed to restore pre-edit config.");
        }
        steps.push({
          step: "prompt_edit_and_rollback",
          ok: resolvedRestored.includes("window-padding-x = 14"),
          detail: {
            workspace: editSession.workspace,
            canRollbackAfterUndo: rolledBack.canRollbackEdit,
          },
        });
      } else {
        const settingsPath = NodePath.join(profileDir, "config", "settings.json");
        const edited = JSON.parse(await NodeFSP.readFile(settingsPath, "utf8")) as Record<
          string,
          unknown
        >;
        edited.buffer_font_size = 18;
        edited.theme = "One Light";
        await NodeFSP.writeFile(settingsPath, `${JSON.stringify(edited, null, 2)}\n`);
        await NodeFSP.copyFile(
          settingsPath,
          NodePath.join(appEvidenceDir, "zed-settings-edited.json"),
        );
        if (gui) {
          await apps.launch(id);
          const secondPid = spawnedPids.at(-1);
          if (secondPid) await waitForRunningCommand(secondPid, profileDir, minimalEnv);
          await stopOwnedPid(secondPid);
        }

        const rolledBack = await apps.rollbackEdit(id);
        const restoredRaw = await NodeFSP.readFile(settingsPath, "utf8");
        await NodeFSP.writeFile(
          NodePath.join(appEvidenceDir, "zed-settings-restored.json"),
          restoredRaw,
        );
        if (rolledBack.canRollbackEdit || restoredRaw.includes('"buffer_font_size": 18')) {
          throw new Error("Zed rollbackEdit failed to restore pre-edit settings.json.");
        }
        steps.push({
          step: "prompt_edit_and_rollback",
          ok: restoredRaw.includes('"show": "never"'),
          detail: {
            workspace: editSession.workspace,
            canRollbackAfterUndo: rolledBack.canRollbackEdit,
          },
        });
      }
    }
    // 5. Undo starter mods + remove managed app while preserving isolated user data.
    for (const modId of modIds) {
      await apps.setMod(id, modId, false);
    }
    const removed = await apps.remove(id);
    const profilePreserved = NodeFS.existsSync(profileDir);
    await assertSyntheticHomeClean(syntheticHome);
    steps.push({
      step: "undo_mods_remove_and_isolation_check",
      ok: !removed.installed && profilePreserved && removed.enabledMods.length === 0,
      detail: { profilePreserved, syntheticHomeClean: true },
    });

    const report = { id, ok: steps.every((s) => s.ok), steps };
    await NodeFSP.writeFile(
      NodePath.join(appEvidenceDir, "report.json"),
      `${JSON.stringify(report, null, 2)}\n`,
    );
    return report;
  } finally {
    for (const pid of spawnedPids) {
      await stopOwnedPid(pid);
    }
    if (id === "brave") await NodeFSP.rm(syntheticHome, { recursive: true, force: true });
    await NodeFSP.rm(workRoot, { recursive: true, force: true }).catch(() => {});
  }
}

function parseArgs(argv: readonly string[]): {
  readonly target: string;
  readonly evidenceDir: string;
  readonly gui: boolean;
} {
  let target = "all";
  let evidenceDir = NodePath.join(NodeOS.tmpdir(), `an-native-e2e-evidence-${Date.now()}`);
  let gui = false;
  for (let i = 0; i < argv.length; i++) {
    const flag = argv[i]!;
    if (flag === "--app") {
      const value = argv[++i];
      if (!value || value.startsWith("--")) {
        throw new Error("Missing value for --app (expected zed, ghostty, zen, brave or all).");
      }
      target = value;
    } else if (flag === "--evidence-dir") {
      const value = argv[++i];
      if (!value || value.startsWith("--")) {
        throw new Error("Missing value for --evidence-dir.");
      }
      evidenceDir = value;
    } else if (flag === "--gui") {
      gui = true;
    } else if (flag === "--cli-only") {
      gui = false;
    } else {
      throw new Error(
        `Unknown argument: ${flag}. Supported flags: --app <zed|ghostty|zen|brave|all>, --evidence-dir <dir>, --cli-only (default), --gui.`,
      );
    }
  }
  return { target, evidenceDir, gui };
}

async function main() {
  const { target, evidenceDir, gui } = parseArgs(process.argv.slice(2));
  const ids: readonly NativeExternalAppId[] =
    target === "all"
      ? (Object.keys(NATIVE_EXTERNAL_APP_MANIFESTS) as NativeExternalAppId[])
      : isNativeExternalAppId(target)
        ? [target]
        : (() => {
            throw new Error(`Unsupported --app value: ${target}`);
          })();

  await NodeFSP.mkdir(evidenceDir, { recursive: true, mode: 0o700 });
  const results = [];
  for (const id of ids) {
    results.push(await verifyApp(id, evidenceDir, gui));
  }
  const summary = {
    verifiedAt: new Date().toISOString(),
    evidenceDir,
    mode: gui ? "gui" : "cli-only",
    ok: results.every((r) => r.ok),
    results,
  };
  await NodeFSP.writeFile(
    NodePath.join(evidenceDir, "summary.json"),
    `${JSON.stringify(summary, null, 2)}\n`,
  );
  console.log(JSON.stringify(summary, null, 2));
  if (!summary.ok) process.exitCode = 1;
}

await main();
