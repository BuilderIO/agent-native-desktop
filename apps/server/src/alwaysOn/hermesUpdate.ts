// @effect-diagnostics nodeBuiltinImport:off globalTimers:off globalDate:off - Drives the Hermes CLI and its git checkout as child processes, outside the Effect runtime so each step can be killed on a timeout.
/**
 * Updates the Hermes the Agent runs on to its stable release and rolls a failed update back.
 * Hermes has no rollback command: its documented way back is to stop the gateway, check out the
 * older release and restore the state saved before the update.
 */
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import type { HermesSmokeResult } from "./hermesSmoke.ts";

const HERMES_UPDATE_CHANNEL = "stable";

export type HermesUpdateCheck =
  | { readonly state: "current" }
  | { readonly state: "available" }
  /** Hermes did not say either way, so nothing is updated. */
  | { readonly state: "unknown"; readonly detail: string };

export type HermesUpdateOutcome =
  | { readonly state: "upToDate"; readonly version: string | null }
  | { readonly state: "updated"; readonly from: string | null; readonly to: string | null }
  /** The update, or the smoke after it, failed and the previous release is running again. */
  | {
      readonly state: "rolledBack";
      readonly version: string | null;
      readonly reason: string;
      /** The smoke on the restored release, so a failure unrelated to the version stays visible. */
      readonly smokeAfterRestore: HermesSmokeResult;
    }
  /** The update failed and the previous release could not be restored: Hermes needs attention. */
  | { readonly state: "rollbackFailed"; readonly reason: string; readonly detail: string }
  /** Nothing was changed: the check failed or there was no way back to take. */
  | { readonly state: "notAttempted"; readonly detail: string };

export type HermesStepResult =
  | { readonly ok: true }
  | { readonly ok: false; readonly detail: string };

/** The side effects of an update, so the order and the rollback rules can be tested alone. */
export interface HermesUpdateSteps {
  readonly check: () => Promise<HermesUpdateCheck>;
  readonly version: () => Promise<string | null>;
  /** The release the install is on, as something `restore` can return to; null when unreadable. */
  readonly revision: () => Promise<string | null>;
  /** Saves the app's Hermes state and returns where, or null when it could not be saved. */
  readonly backup: () => Promise<string | null>;
  readonly update: () => Promise<HermesStepResult>;
  /** Starts Hermes fresh on whatever code is installed and runs the reply/tool/card smoke. */
  readonly smoke: () => Promise<HermesSmokeResult>;
  readonly restore: (revision: string, backup: string) => Promise<HermesStepResult>;
}

export async function runHermesUpdate(steps: HermesUpdateSteps): Promise<HermesUpdateOutcome> {
  const check = await steps.check();
  if (check.state === "unknown") return { state: "notAttempted", detail: check.detail };
  if (check.state === "current") return { state: "upToDate", version: await steps.version() };

  // The way back is taken before anything changes; an update with no way back is not started.
  const revision = await steps.revision();
  if (revision === null) {
    return { state: "notAttempted", detail: "Could not read the installed Hermes release." };
  }
  const backup = await steps.backup();
  if (backup === null) {
    return { state: "notAttempted", detail: "Could not save Hermes's state before updating." };
  }
  const from = await steps.version();

  const rollBack = async (reason: string): Promise<HermesUpdateOutcome> => {
    const restored = await steps.restore(revision, backup);
    if (!restored.ok) return { state: "rollbackFailed", reason, detail: restored.detail };
    return {
      state: "rolledBack",
      version: await steps.version(),
      reason,
      smokeAfterRestore: await steps.smoke(),
    };
  };

  const updated = await steps.update();
  if (!updated.ok) return rollBack(`The update failed: ${updated.detail}`);
  const smoke = await steps.smoke();
  if (!smoke.ok) return rollBack(`The updated Hermes failed its smoke: ${smoke.detail}`);
  return { state: "updated", from, to: await steps.version() };
}

const UP_TO_DATE =
  /up to date with|no newer release|checkout is newer than the selected release|holding at this build/i;
const AVAILABLE = /selected release available|update available/i;

/** `hermes update --check` exits 0 either way; only its text says. */
export function classifyHermesUpdateCheck(output: string, code: number | null): HermesUpdateCheck {
  if (code === 0 && UP_TO_DATE.test(output)) return { state: "current" };
  if (code === 0 && AVAILABLE.test(output)) return { state: "available" };
  return {
    state: "unknown",
    detail:
      output.replace(/\s+/g, " ").trim().slice(0, 200) ||
      `hermes exited with ${code ?? "no code"}.`,
  };
}

const COMMAND_TIMEOUT_MS = 30 * 60_000;
const QUICK_TIMEOUT_MS = 60_000;

interface Captured {
  readonly code: number | null;
  readonly output: string;
  readonly timedOut: boolean;
}

function capture(
  command: string,
  args: ReadonlyArray<string>,
  options: { readonly env: NodeJS.ProcessEnv; readonly cwd: string; readonly timeoutMs: number },
): Promise<Captured> {
  return new Promise((resolve) => {
    const chunks: string[] = [];
    let timedOut = false;
    const child = NodeChildProcess.spawn(command, [...args], {
      cwd: options.cwd,
      env: options.env,
      stdio: ["ignore", "pipe", "pipe"],
    });
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill();
    }, options.timeoutMs);
    child.stdout.on("data", (chunk: Buffer) => chunks.push(chunk.toString("utf8")));
    child.stderr.on("data", (chunk: Buffer) => chunks.push(chunk.toString("utf8")));
    child.on("error", (error) => {
      clearTimeout(timer);
      resolve({ code: null, output: error.message, timedOut });
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({ code, output: chunks.join(""), timedOut });
    });
  });
}

const oneLine = (text: string) => text.replace(/\s+/g, " ").trim().slice(0, 200);
const failed = (result: Captured): HermesStepResult => ({
  ok: false,
  detail: result.timedOut ? "Timed out." : oneLine(result.output) || `Exited with ${result.code}.`,
});

/**
 * The git checkout `hermes` runs from. The command on PATH is a wrapper that execs the install's
 * own launcher, which lives inside the checkout.
 */
export function findHermesCheckout(command: string): string | null {
  try {
    let launcher = NodeFS.realpathSync(command);
    const head = NodeFS.readFileSync(launcher, "utf8").slice(0, 2_000);
    const exec = /^exec\s+"?([^"\s]+)"?/m.exec(head);
    if (head.startsWith("#!") && exec?.[1] !== undefined) launcher = NodeFS.realpathSync(exec[1]);
    for (let directory = NodePath.dirname(launcher); ; directory = NodePath.dirname(directory)) {
      if (NodeFS.existsSync(NodePath.join(directory, ".git"))) return directory;
      if (directory === NodePath.dirname(directory)) return null;
    }
  } catch {
    return null;
  }
}

export interface HermesUpdateEnvironment {
  readonly command: string;
  /** The app's Hermes data root environment, so state is saved and restored there and nowhere else. */
  readonly env: NodeJS.ProcessEnv;
  readonly home: string;
  /** Ends the app's gateway so no process holds the code being swapped. */
  readonly stopGateway: () => Promise<void>;
  /** Starts the app's gateway fresh under the current route, then runs the smoke against it. */
  readonly smoke: () => Promise<HermesSmokeResult>;
}

export function makeHermesUpdateSteps(environment: HermesUpdateEnvironment): HermesUpdateSteps {
  const { command, env, home } = environment;
  const hermes = (args: ReadonlyArray<string>, timeoutMs = COMMAND_TIMEOUT_MS) =>
    capture(command, args, { env, cwd: home, timeoutMs });
  const checkout = findHermesCheckout(command);
  const git = (args: ReadonlyArray<string>) =>
    capture("git", ["-C", checkout ?? home, ...args], {
      env,
      cwd: home,
      timeoutMs: QUICK_TIMEOUT_MS,
    });

  return {
    check: async () => {
      const result = await hermes(
        ["update", "--check", "--channel", HERMES_UPDATE_CHANNEL],
        QUICK_TIMEOUT_MS * 2,
      );
      return classifyHermesUpdateCheck(result.output, result.timedOut ? null : result.code);
    },
    version: async () => {
      const result = await hermes(["--version"], QUICK_TIMEOUT_MS);
      return /v?(\d+\.\d+\.\d+\S*)/.exec(result.output)?.[1] ?? null;
    },
    revision: async () => {
      if (checkout === null) return null;
      const result = await git(["rev-parse", "HEAD"]);
      const revision = result.output.trim();
      return result.code === 0 && /^[0-9a-f]{40}$/.test(revision) ? revision : null;
    },
    backup: async () => {
      const directory = NodePath.join(home, "backups", "hermes-update");
      try {
        NodeFS.mkdirSync(directory, { recursive: true });
      } catch {
        return null;
      }
      const target = NodePath.join(
        directory,
        `pre-update-${new Date().toISOString().replace(/[:.]/g, "-")}.zip`,
      );
      const result = await hermes(["backup", "--output", target, "--keep", "3"]);
      return result.code === 0 && NodeFS.existsSync(target) ? target : null;
    },
    update: async () => {
      await environment.stopGateway();
      const result = await hermes([
        "update",
        "--yes",
        "--channel",
        HERMES_UPDATE_CHANNEL,
        "--keep-stash",
        "--no-gateway-restart",
      ]);
      return result.code === 0 && !result.timedOut ? { ok: true } : failed(result);
    },
    smoke: environment.smoke,
    restore: async (revision, backup) => {
      if (checkout === null) return { ok: false, detail: "Could not find the Hermes install." };
      await environment.stopGateway();
      const checkedOut = await git(["checkout", "--detach", revision]);
      if (checkedOut.code !== 0) return failed(checkedOut);
      const imported = await hermes(["import", "--force", backup]);
      return imported.code === 0 && !imported.timedOut ? { ok: true } : failed(imported);
    },
  };
}
