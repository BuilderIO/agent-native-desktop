// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-timers, effecttsgo/global-date -- Owned process-group supervisor for local web app runtimes (pure Node, no Electron dependency).
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as NodeChildProcess from "node:child_process";
import type * as NodeStream from "node:stream";

const DEFAULT_GRACE_MS = 5_000;
const DEFAULT_HELPER_GRACE_MS = 250;
const FALLBACK_WAIT_SLACK_MS = 1_500;
const POST_KILL_WAIT_MS = 500;
const POLL_INTERVAL_MS = 50;

// Detached POSIX PGID leader that stays alive until teardown completes so the kernel cannot
// recycle its PGID while descendants exist; `kill(0, SIGKILL)` atomically ends stubborn helpers
// together with the supervisor on stdin EOF (stop or parent exit) or early app exit.
const SUPERVISOR_SCRIPT = `
const cp = require("node:child_process");
process.on("SIGTERM", () => {});
let buf = "";
let started = false;
let childDone = false;
let tearingDown = false;
let graceMs = 5000;
let helperGraceMs = 250;
const waiters = [];
const waitChild = () =>
  childDone ? Promise.resolve() : new Promise((resolve) => waiters.push(resolve));
const markChildDone = () => {
  if (childDone) return;
  childDone = true;
  for (const resolve of waiters.splice(0)) resolve();
};
const teardown = async (waitForChild) => {
  if (tearingDown) return;
  tearingDown = true;
  try {
    try { process.kill(0, "SIGTERM"); } catch {}
    if (waitForChild && !childDone) {
      let timer;
      await Promise.race([
        waitChild(),
        new Promise((resolve) => { timer = setTimeout(resolve, graceMs); }),
      ]);
      clearTimeout(timer);
    }
    if (childDone && helperGraceMs > 0) {
      await new Promise((resolve) => setTimeout(resolve, helperGraceMs));
    }
  } finally {
    try { process.kill(0, "SIGKILL"); } catch {}
    process.exit(1);
  }
};
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => {
  if (started) return;
  buf += chunk;
  const nl = buf.indexOf("\\n");
  if (nl === -1) return;
  started = true;
  let cfg;
  try {
    cfg = JSON.parse(buf.slice(0, nl));
    buf = "";
  } catch {
    process.exit(2);
    return;
  }
  if (typeof cfg.graceMs === "number" && cfg.graceMs >= 0) graceMs = cfg.graceMs;
  if (typeof cfg.helperGraceMs === "number" && cfg.helperGraceMs >= 0)
    helperGraceMs = cfg.helperGraceMs;
  const child = cp.spawn(cfg.command, cfg.args, {
    cwd: cfg.cwd,
    env: cfg.env,
    stdio: ["ignore", "ignore", "inherit"],
    detached: false,
  });
  child.once("error", () => {
    markChildDone();
    process.exit(127);
  });
  child.once("exit", () => {
    markChildDone();
    void teardown(false);
  });
  if (process.stdin.readableEnded) void teardown(true);
});
const onParentClose = () => {
  if (!started) {
    process.exit(1);
    return;
  }
  void teardown(true);
};
process.stdin.once("end", onParentClose);
process.stdin.once("close", onParentClose);
process.stdin.resume();
`;

interface SpawnLocalWebProcessOptions {
  readonly cwd: string;
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly stderr?: "ignore" | "pipe";
  readonly graceMs?: number;
  readonly helperGraceMs?: number;
}

export interface ManagedLocalWebProcess {
  readonly pid: number | undefined;
  readonly stderr: NodeStream.Readable | null;
  readonly exited: Promise<void>;
  readonly hasExited: () => boolean;
  readonly stop: () => Promise<boolean>;
}

interface OwnedStopHarness {
  readonly pid: number | undefined;
  readonly isLeaderExited: () => boolean;
  readonly requestStop: () => void;
  readonly waitForLeaderExit: (timeoutMs: number) => Promise<boolean>;
  readonly signalLiveGroup: (pgid: number, signal: NodeJS.Signals) => boolean;
  readonly isGroupAlive: (pgid: number) => boolean;
  readonly gracefulWaitMs: number;
  readonly postKillWaitMs?: number;
}

function defaultIsGroupAlive(pgid: number): boolean {
  if (!Number.isSafeInteger(pgid) || pgid <= 1) return false;
  try {
    process.kill(-pgid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException | undefined)?.code !== "ESRCH";
  }
}

function defaultSignalGroup(pgid: number, signal: NodeJS.Signals): boolean {
  if (!Number.isSafeInteger(pgid) || pgid <= 1) return false;
  try {
    process.kill(-pgid, signal);
    return true;
  } catch {
    return false;
  }
}

async function waitUntil(check: () => boolean, timeoutMs: number): Promise<boolean> {
  if (check()) return true;
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    await new Promise<void>((resolve) => setTimeout(resolve, POLL_INTERVAL_MS));
    if (check()) return true;
  }
  return check();
}

// Coordinates graceful supervisor teardown and escalates to SIGKILL ONLY while the owned
// supervisor leader is still alive and unreaped (so its PGID cannot be recycled). Never signals a
// PID after the leader has exited, and returns false if the leader or group remains alive.
export async function stopOwnedSupervisor(harness: OwnedStopHarness): Promise<boolean> {
  const pgid = harness.pid;
  const postKillWaitMs = harness.postKillWaitMs ?? POST_KILL_WAIT_MS;
  if (pgid === undefined || pgid <= 1) return harness.isLeaderExited();

  if (harness.isLeaderExited()) {
    return waitUntil(() => !harness.isGroupAlive(pgid), postKillWaitMs);
  }

  harness.requestStop();
  const exitedGracefully = await harness.waitForLeaderExit(harness.gracefulWaitMs);

  if (!exitedGracefully && !harness.isLeaderExited()) {
    // Leader is still alive and unreaped: PGID is guaranteed owned by us.
    harness.signalLiveGroup(pgid, "SIGKILL");
    await harness.waitForLeaderExit(postKillWaitMs);
  }

  if (!harness.isLeaderExited()) return false;
  return waitUntil(() => !harness.isGroupAlive(pgid), postKillWaitMs);
}

export function spawnLocalWebProcess(
  command: string,
  args: readonly string[],
  options: SpawnLocalWebProcessOptions,
): ManagedLocalWebProcess {
  const isPosix = HostProcess.Platform.defaultValue() !== "win32";
  const graceMs = options.graceMs ?? DEFAULT_GRACE_MS;
  const helperGraceMs = options.helperGraceMs ?? DEFAULT_HELPER_GRACE_MS;

  if (!isPosix) {
    const child = NodeChildProcess.spawn(command, [...args], {
      cwd: options.cwd,
      stdio: ["ignore", "ignore", options.stderr === "pipe" ? "pipe" : "ignore"],
      env: { ...options.env },
    });
    let done = false;
    let resolveExited!: () => void;
    const exited = new Promise<void>((resolve) => {
      resolveExited = resolve;
    });
    const finish = () => {
      if (done) return;
      done = true;
      resolveExited();
    };
    child.once("error", finish);
    child.once("exit", finish);
    let stopPromise: Promise<boolean> | undefined;
    return {
      pid: child.pid,
      stderr: child.stderr,
      exited,
      hasExited: () => done || child.exitCode !== null || child.signalCode !== null,
      stop: () => {
        stopPromise ??= (async () => {
          if (!done && child.exitCode === null && child.signalCode === null) {
            child.kill("SIGTERM");
            let timer: ReturnType<typeof setTimeout> | undefined;
            await Promise.race([
              exited,
              new Promise<void>((resolve) => {
                timer = setTimeout(resolve, graceMs);
              }),
            ]);
            clearTimeout(timer);
            if (!done && child.exitCode === null && child.signalCode === null) {
              child.kill("SIGKILL");
              await Promise.race([
                exited,
                new Promise<void>((resolve) => setTimeout(resolve, POST_KILL_WAIT_MS)),
              ]);
            }
          }
          return done || child.exitCode !== null || child.signalCode !== null;
        })();
        return stopPromise;
      },
    };
  }

  const supervisor = NodeChildProcess.spawn(process.execPath, ["-e", SUPERVISOR_SCRIPT], {
    cwd: options.cwd,
    stdio: ["pipe", "ignore", options.stderr === "pipe" ? "pipe" : "ignore"],
    env: {
      ELECTRON_RUN_AS_NODE: "1",
      PATH: "/usr/bin:/bin:/usr/sbin:/sbin",
      LANG: "en_US.UTF-8",
    },
    detached: true,
  });

  let supervisorDone = false;
  let resolveExited!: () => void;
  const exited = new Promise<void>((resolve) => {
    resolveExited = resolve;
  });
  const markExited = () => {
    if (supervisorDone) return;
    supervisorDone = true;
    resolveExited();
  };
  supervisor.once("error", markExited);
  supervisor.once("exit", markExited);

  const isLeaderExited = () =>
    supervisorDone || supervisor.exitCode !== null || supervisor.signalCode !== null;

  // Send launch config over the private stdin pipe (never argv/env) and keep stdin open as the
  // parent-liveness signal: closing it or abrupt parent death triggers supervisor group teardown.
  const stdin = supervisor.stdin;
  if (stdin) {
    stdin.on("error", () => {});
    const payload = JSON.stringify({
      command,
      args: [...args],
      cwd: options.cwd,
      env: options.env,
      graceMs,
      helperGraceMs,
    });
    stdin.write(`${payload}\n`);
  }

  let stopPromise: Promise<boolean> | undefined;

  return {
    pid: supervisor.pid,
    stderr: supervisor.stderr,
    exited,
    hasExited: isLeaderExited,
    stop: () => {
      stopPromise ??= stopOwnedSupervisor({
        pid: supervisor.pid,
        isLeaderExited,
        requestStop: () => {
          if (stdin && !stdin.destroyed && !stdin.writableEnded) {
            stdin.end();
          }
        },
        waitForLeaderExit: async (timeoutMs) => {
          if (isLeaderExited()) return true;
          let timer: ReturnType<typeof setTimeout> | undefined;
          await Promise.race([
            exited,
            new Promise<void>((resolve) => {
              timer = setTimeout(resolve, timeoutMs);
            }),
          ]);
          clearTimeout(timer);
          return isLeaderExited();
        },
        signalLiveGroup: defaultSignalGroup,
        isGroupAlive: defaultIsGroupAlive,
        gracefulWaitMs: graceMs + helperGraceMs + FALLBACK_WAIT_SLACK_MS,
      });
      return stopPromise;
    },
  };
}
