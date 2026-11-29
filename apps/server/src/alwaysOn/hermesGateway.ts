// @effect-diagnostics nodeBuiltinImport:off globalTimers:off globalDate:off - A long-lived child process owned for the life of the server, started and stopped from outside the Effect runtime.
/**
 * `hermes acp` is only a viewer: the model route and MCP servers belong to one gateway per data
 * root, and it keeps the environment it started with. The app starts it with the current route
 * and replaces it when the route changes.
 */
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

export type HermesGatewayOutcome =
  | { readonly state: "running"; readonly key: string; readonly restarted: boolean }
  | { readonly state: "failed"; readonly detail: string };

export interface HermesGatewayStart {
  readonly command: string;
  readonly home: string;
  readonly env: NodeJS.ProcessEnv;
  /** Identifies what the environment carries; a different key replaces a gateway started under another. */
  readonly key: string;
  readonly readyTimeoutMs?: number;
}

const DETAIL_LIMIT = 200;
const STATUS_TIMEOUT_MS = 15_000;
const STOP_TIMEOUT_MS = 20_000;
const POLL_INTERVAL_MS = 500;
// The first start under a new data root prepares its Python runtime, which takes a while.
const DEFAULT_READY_TIMEOUT_MS = 5 * 60_000;

const oneLine = (text: string) => text.replace(/\s+/g, " ").trim().slice(0, DETAIL_LIMIT);
const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** What `hermes gateway <verb>` printed, and whether it exited at all in time. */
function runVerb(
  command: string,
  verb: string,
  env: NodeJS.ProcessEnv,
  timeoutMs: number,
): Promise<{ readonly output: string; readonly timedOut: boolean }> {
  return new Promise((resolve) => {
    const chunks: string[] = [];
    const child = NodeChildProcess.spawn(command, ["gateway", verb], {
      cwd: env.HERMES_HOME,
      env,
      stdio: ["ignore", "pipe", "pipe"],
    });
    const settle = (timedOut: boolean) => {
      clearTimeout(timer);
      resolve({ output: chunks.join(""), timedOut });
    };
    const timer = setTimeout(() => {
      child.kill();
      settle(true);
    }, timeoutMs);
    child.stdout.on("data", (chunk: Buffer) => chunks.push(chunk.toString("utf8")));
    child.stderr.on("data", (chunk: Buffer) => chunks.push(chunk.toString("utf8")));
    child.on("error", (error) => {
      chunks.push(error.message);
      settle(false);
    });
    child.on("close", () => settle(false));
  });
}

/** `hermes gateway status` exits 0 whether or not a gateway is up; only its text says. */
export async function hermesGatewayIsRunning(
  command: string,
  env: NodeJS.ProcessEnv,
): Promise<boolean> {
  const { output } = await runVerb(command, "status", env, STATUS_TIMEOUT_MS);
  return /gateway is running/i.test(output);
}

export interface HermesGateway {
  /** Starts the gateway under `start.env`, or leaves the one already started under the same key. */
  readonly ensure: (start: HermesGatewayStart) => Promise<HermesGatewayOutcome>;
  /** Stops the gateway this server started, and any other one holding the same data root. */
  readonly stop: (command: string, home: string, env: NodeJS.ProcessEnv) => Promise<void>;
  /** The key the live gateway was started under, or null when this server has none running. */
  readonly runningKey: () => string | null;
}

export function makeHermesGateway(): HermesGateway {
  let current: {
    readonly child: NodeChildProcess.ChildProcess;
    readonly key: string;
    exited: boolean;
  } | null = null;

  const stop: HermesGateway["stop"] = async (command, _home, env) => {
    const previous = current;
    current = null;
    // `gateway stop` is scoped to the data root in `env`, so it also ends a gateway a `hermes acp`
    // viewer started on its own (with no route) or one left behind by an earlier server.
    await runVerb(command, "stop", env, STOP_TIMEOUT_MS);
    if (previous !== null && !previous.exited) {
      previous.child.kill("SIGTERM");
      const deadline = Date.now() + STOP_TIMEOUT_MS;
      while (!previous.exited && Date.now() < deadline) await sleep(100);
      if (!previous.exited) previous.child.kill("SIGKILL");
    }
  };

  const ensure: HermesGateway["ensure"] = async (start) => {
    if (current !== null && !current.exited && current.key === start.key) {
      return { state: "running", key: start.key, restarted: false };
    }
    await stop(start.command, start.home, start.env);
    const logDirectory = NodePath.join(start.home, "logs");
    let logFd: number;
    try {
      NodeFS.mkdirSync(logDirectory, { recursive: true });
      logFd = NodeFS.openSync(NodePath.join(logDirectory, "app-gateway.log"), "a");
    } catch (error) {
      return {
        state: "failed",
        detail: oneLine(`Could not open the gateway log: ${(error as Error).message}`),
      };
    }
    // Not the server's directory: Hermes's first-run setup runs `pnpm`, which refuses to start under
    // a project whose `packageManager` is a different pnpm.
    const child = NodeChildProcess.spawn(start.command, ["gateway", "run"], {
      cwd: start.home,
      env: start.env,
      stdio: ["ignore", logFd, logFd],
    });
    NodeFS.closeSync(logFd);
    const started = { child, key: start.key, exited: false };
    current = started;
    let spawnError: string | null = null;
    child.on("error", (error) => {
      spawnError = error.message;
      started.exited = true;
    });
    child.on("exit", () => {
      started.exited = true;
      if (current === started) current = null;
    });

    const deadline = Date.now() + (start.readyTimeoutMs ?? DEFAULT_READY_TIMEOUT_MS);
    while (Date.now() < deadline) {
      if (started.exited) {
        return {
          state: "failed",
          detail: oneLine(spawnError ?? "The Hermes gateway exited while starting."),
        };
      }
      if (await hermesGatewayIsRunning(start.command, start.env)) {
        return { state: "running", key: start.key, restarted: true };
      }
      await sleep(POLL_INTERVAL_MS);
    }
    await stop(start.command, start.home, start.env);
    return { state: "failed", detail: "The Hermes gateway did not become ready in time." };
  };

  return {
    ensure,
    stop,
    runningKey: () => (current !== null && !current.exited ? current.key : null),
  };
}
