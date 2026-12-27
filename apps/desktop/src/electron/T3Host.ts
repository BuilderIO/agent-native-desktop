// oxlint-disable effecttsgo/node-builtin-import -- The standalone release needs a real executable, adjacent assets and lifecycle signals.
// oxlint-disable effecttsgo/global-date -- Bounded polling for a leftover server runs outside any Effect fiber.
// oxlint-disable effecttsgo/global-timers -- Startup waits and leftover polling run at a child process boundary outside any Effect fiber.
import * as NodeSqlite from "node:sqlite";
import { isObject } from "effect/Predicate";
import { directory as checkDirectory, readJson } from "./SourceModStore.ts";
import { guestPort } from "./T3GuestPort.ts";
import { macProviders } from "./T3MacAgents.ts";
import { trackLocalModWork } from "./LocalModActivity.ts";
import { t3Guest } from "@agent-native/shell/t3Guest";
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodeNet from "node:net";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as NodePath from "node:path";
import * as NodeStreamPromises from "node:stream/promises";
import * as NodeUtil from "node:util";

export interface T3RuntimePin {
  readonly version: string;
  readonly executableHash: string;
  readonly clientHash: string;
}

export interface T3RuntimeSpec extends T3RuntimePin {
  readonly archive: string;
  readonly archiveHash: string;
}

export const version = t3Guest.version;
// Signed 0.2.859 shipped this verified nightly without runtime/installed.json.
const legacyT3RuntimePin: T3RuntimePin = {
  version: "0.1.16-nightly.20261212.6106",
  executableHash: "c0532e6d0cde76c545d8de978a315c93594b3060a64f28bb18fc637c2642340f",
  clientHash: "4ae2c9d21585ba2420f235a572edf686e1a9be56af3cf560e98b5437947b041f",
};
const host = "127.0.0.1";
const maxArchiveBytes = 256 * 1024 * 1024;
const sha256Pattern = /^[a-f0-9]{64}$/;
const versionPattern = /^[0-9A-Za-z._-]+$/;
const execFile = NodeUtil.promisify(NodeChildProcess.execFile);

export type T3LaunchFailure = "already-running" | "exited" | "timeout";

/** A T3 start failure with a short summary and a bounded, scrubbed detail that is safe to show or share. */
// oxlint-disable-next-line effecttsgo/extends-native-error -- crosses the desktop IPC boundary as a plain Error with a failure code.
export class T3LaunchError extends Error {
  readonly code: T3LaunchFailure;
  readonly detail: string;
  constructor(code: T3LaunchFailure, summary: string, detail: string) {
    super(detail ? `${summary}\n\nDetails:\n${detail}` : summary);
    this.name = "T3LaunchError";
    this.code = code;
    this.detail = detail;
  }
}

const maxDetailLines = 12;
const maxDetailLineLength = 300;

/** Keeps only what helps diagnose a failed start: no tokens, keys, user names or install paths. */
export function sanitizeT3Output(text: string, root: string): string {
  const scrubbed = text
    .replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, "")
    .replace(/[\x00-\x08\x0b-\x1f\x7f]/g, "")
    .replaceAll(root, "<app data>")
    .replaceAll(NodeOS.homedir(), "~")
    .replace(/\/(Users|home)\/[^/\s'"]+/g, "/$1/…")
    .replace(/\b(Bearer|Basic)\s+\S+/gi, "$1 …")
    .replace(/(token|key|secret|password|authorization)([=:]\s*)\S+/gi, "$1$2…")
    .replace(/[A-Za-z0-9_+/=-]{32,}/g, "…");
  return scrubbed
    .split("\n")
    .map((line) => line.trimEnd().slice(0, maxDetailLineLength))
    .filter((line) => line.trim() !== "")
    .slice(-maxDetailLines)
    .join("\n");
}

// Capture the native platform before tests simulate a macOS guest on a Linux host.
const nativeMac = HostProcess.Platform.defaultValue() === "darwin";
const escapeRegExp = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

async function detachedOwner(root: string) {
  const state = NodePath.join(root, "profile", "userdata");
  const record = NodePath.join(state, "server-runtime.json");
  try {
    const raw = await NodeFSP.readFile(record, "utf8");
    const { version, pid, port, origin, ownerId, serviceManaged } = JSON.parse(raw) as {
      version?: number;
      pid?: number;
      port?: number;
      origin?: string;
      ownerId?: string;
      serviceManaged?: boolean;
    };
    if (
      version !== 1 ||
      !pid ||
      !Number.isSafeInteger(pid) ||
      pid <= 1 ||
      !port ||
      !Number.isInteger(port) ||
      port < 1 ||
      port > 65535 ||
      origin !== `http://${host}:${port}` ||
      typeof ownerId !== "string" ||
      !ownerId ||
      serviceManaged
    )
      return;

    // Only the recorded process may own this profile. Never search other sessions or read their environments.
    const base = escapeRegExp(root);
    const ours = new RegExp(
      `^1\\s+(?:/bin/sh )?${base}/(?:runtime/[\\w.-]+|tmp/client-[\\w-]+)/t3 serve --no-browser --host 127[.]0[.]0[.]1 --port ${port}$`,
    );
    const { stdout } = await execFile(
      "/bin/ps",
      ["-ww", "-p", String(pid), "-o", "ppid=,command="],
      { timeout: 2000 },
    );
    if (!ours.test(stdout.trim())) return;
    if (nativeMac) {
      const lock = NodePath.join(state, "server-owner.sqlite");
      const holder = await execFile("/usr/sbin/lsof", ["-a", "-p", String(pid), "-t", lock], {
        timeout: 2000,
      });
      if (holder.stdout.trim() !== String(pid)) return;
    }
    if ((await NodeFSP.readFile(record, "utf8")) !== raw) return;
    return pid;
  } catch {
    return;
  }
}

async function recoverDetachedOwner(root: string, signal: AbortSignal) {
  const pid = await detachedOwner(root);
  if (!pid) return false;
  if (guestWorkActive(root))
    throw new T3LaunchError(
      "already-running",
      "A T3 session from earlier may still have work in progress. Try again when it finishes.",
      "",
    );
  signal.throwIfAborted();
  try {
    process.kill(pid, "SIGTERM");
    const deadline = Date.now() + 10_000;
    while (Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 100));
      signal.throwIfAborted();
      process.kill(pid, 0);
    }
  } catch (error) {
    signal.throwIfAborted();
    if ((error as NodeJS.ErrnoException).code === "ESRCH") return true;
  }
  throw new T3LaunchError(
    "already-running",
    "A T3 session from earlier did not close. Try again in a moment.",
    `T3 process ${pid} is still running`,
  );
}

type InstalledRuntimes = {
  readonly active: T3RuntimePin;
  readonly previous?: T3RuntimePin;
};

function parseRuntimePin(value: unknown): T3RuntimePin | undefined {
  if (!value || typeof value !== "object") return undefined;
  const candidate = value as { version?: unknown; executableHash?: unknown; clientHash?: unknown };
  if (
    typeof candidate.version === "string" &&
    versionPattern.test(candidate.version) &&
    candidate.version !== "." &&
    candidate.version !== ".." &&
    typeof candidate.executableHash === "string" &&
    sha256Pattern.test(candidate.executableHash) &&
    typeof candidate.clientHash === "string" &&
    sha256Pattern.test(candidate.clientHash)
  ) {
    return {
      version: candidate.version,
      executableHash: candidate.executableHash,
      clientHash: candidate.clientHash,
    };
  }
  return undefined;
}

async function readInstalledRuntimes(base: string): Promise<InstalledRuntimes | undefined> {
  try {
    const raw = JSON.parse(
      await NodeFSP.readFile(NodePath.join(base, "installed.json"), "utf8"),
    ) as { active?: unknown; previous?: unknown };
    const active = parseRuntimePin(raw.active);
    if (!active) return undefined;
    const previous = parseRuntimePin(raw.previous);
    return {
      active,
      ...(previous && previous.version !== active.version ? { previous } : {}),
    };
  } catch {
    return undefined;
  }
}

async function writeInstalledRuntimes(base: string, state: InstalledRuntimes) {
  const temp = NodePath.join(base, NodeCrypto.randomUUID() + ".tmp");
  try {
    await NodeFSP.writeFile(temp, JSON.stringify(state), { flag: "wx", mode: 0o600 });
    await NodeFSP.rename(temp, NodePath.join(base, "installed.json"));
  } catch (error) {
    await NodeFSP.rm(temp, { force: true }).catch(() => {});
    throw error;
  }
}

async function pruneOldRuntimes(base: string, keep: ReadonlySet<string>) {
  const entries = await NodeFSP.readdir(base, { withFileTypes: true }).catch(() => []);
  await Promise.all(
    entries
      .filter(
        (entry) =>
          entry.isDirectory() && !entry.name.startsWith(".install-") && !keep.has(entry.name),
      )
      .map((entry) =>
        NodeFSP.rm(NodePath.join(base, entry.name), { recursive: true, force: true }).catch(
          () => {},
        ),
      ),
  );
}

async function pruneInterruptedInstalls(base: string) {
  for (const entry of await NodeFSP.readdir(base, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const owner = /^\.install-([1-9]\d{0,9})-[A-Za-z0-9]{6}$/.exec(entry.name);
    if (!owner) continue;
    try {
      process.kill(Number(owner[1]), 0);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ESRCH") {
        await NodeFSP.rm(NodePath.join(base, entry.name), { recursive: true, force: true }).catch(
          () => {},
        );
      }
    }
  }
}

async function matches(path: string, expected: string, signal: AbortSignal) {
  const info = await NodeFSP.lstat(path).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== "ENOENT") throw error;
    return undefined;
  });
  if (!info) return false;
  if (!info.isFile()) throw new Error("Invalid T3 release file.");
  const hash = NodeCrypto.createHash("sha256");
  await NodeStreamPromises.pipeline(NodeFS.createReadStream(path), hash, { signal });
  return hash.digest("hex") === expected;
}

async function matchesRuntime(runtime: string, pin: T3RuntimePin, signal: AbortSignal) {
  const hashes = await Promise.all([
    matches(NodePath.join(runtime, "t3"), pin.executableHash, signal),
    matches(NodePath.join(runtime, "client", "index.html"), pin.clientHash, signal),
  ]);
  return hashes.every(Boolean);
}

async function verifyInstalledRuntime(base: string, pin: T3RuntimePin, signal: AbortSignal) {
  const runtime = NodePath.join(base, pin.version);
  const info = await NodeFSP.lstat(runtime).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== "ENOENT") throw error;
    return undefined;
  });
  if (!info?.isDirectory()) return undefined;
  try {
    return (await matchesRuntime(runtime, pin, signal)) ? runtime : undefined;
  } catch {
    return undefined;
  }
}

async function runtimeFor(
  root: string,
  spec: T3RuntimeSpec,
  signal: AbortSignal,
  beforePublish?: () => void,
  onDownload?: (active: boolean) => void,
) {
  const base = NodePath.join(root, "runtime");
  const runtime = NodePath.join(base, spec.version);
  await NodeFSP.mkdir(base, { recursive: true, mode: 0o700 });
  const cached = await NodeFSP.lstat(runtime).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== "ENOENT") throw error;
    return undefined;
  });
  if (cached) {
    if (!cached.isDirectory()) throw new Error("Invalid T3 runtime directory.");
    if (await matchesRuntime(runtime, spec, signal)) return runtime;
  }

  signal.throwIfAborted();
  // Only a missing or repaired runtime downloads; the stage ends with this function.
  onDownload?.(true);
  using _download = { [Symbol.dispose]: () => onDownload?.(false) };
  await pruneInterruptedInstalls(base);
  await using scratch = await NodeFSP.mkdtempDisposable(
    NodePath.join(base, `.install-${process.pid}-`),
  );
  const archive = NodePath.join(scratch.path, "release.tar.gz");
  // oxlint-disable-next-line effecttsgo/global-fetch -- Public release download without Electron cookies.
  const response = await fetch(spec.archive, {
    credentials: "omit",
    signal: AbortSignal.any([signal, AbortSignal.timeout(180_000)]),
  });
  if (!response.ok || !response.body) throw new Error(`T3 download failed (${response.status}).`);
  let bytes = 0;
  await NodeStreamPromises.pipeline(
    response.body,
    async function* (chunks) {
      for await (const chunk of chunks) {
        bytes += chunk.byteLength;
        if (bytes > maxArchiveBytes) throw new Error("T3 archive too large.");
        yield chunk;
      }
    },
    NodeFS.createWriteStream(archive, { flags: "wx", mode: 0o600 }),
    { signal },
  );
  if (!(await matches(archive, spec.archiveHash, signal))) throw new Error("T3 SHA-256 mismatch.");
  const staging = NodePath.join(scratch.path, "next");
  await NodeFSP.mkdir(staging, { mode: 0o700 });
  await execFile("/usr/bin/tar", ["-xf", archive, "--strip-components=1", "-C", staging], {
    signal,
    timeout: 90_000,
    env: { PATH: "/usr/bin:/bin" },
  });
  if (!(await matchesRuntime(staging, spec, signal))) throw new Error("T3 SHA-256 mismatch.");
  signal.throwIfAborted();
  if (cached) {
    // Another launcher may have repaired this version while the download was in flight.
    const current = await NodeFSP.lstat(runtime);
    if (current.ino !== cached.ino || current.dev !== cached.dev)
      throw new Error("The T3 runtime changed during repair. Try again.");
  }
  signal.throwIfAborted();
  beforePublish?.();
  const damaged = NodePath.join(scratch.path, "damaged");
  if (cached) await NodeFSP.rename(runtime, damaged);
  try {
    await NodeFSP.rename(staging, runtime);
  } catch (error) {
    if (cached) await NodeFSP.rename(damaged, runtime);
    throw error;
  }
  return runtime;
}

// Only a new T3 profile may be seeded. T3 owns all subsequent provider settings.
export async function configureFirstLaunch(
  profile: string,
  account?: () => { homedir: string; username: string; shell: string | null },
) {
  const dir = NodePath.join(profile, "userdata");
  const file = NodePath.join(dir, "settings.json");
  if (
    await NodeFSP.lstat(dir).then(
      () => true,
      (error: NodeJS.ErrnoException) => {
        if (error.code !== "ENOENT") throw error;
        return false;
      },
    )
  )
    return;
  const providerInstances = account ? macProviders(account()) : undefined;
  await NodeFSP.mkdir(dir, { mode: 0o700 });
  await NodeFSP.writeFile(file, JSON.stringify({ providerInstances, defaultRuntimeMode: "auto" }), {
    flag: "wx",
    mode: 0o600,
  });
}

// An existing profile may have been seeded with the Mac account by an older launcher.
// Guest provider settings override the process environment. Never rewrite user choices.
async function isolatedProviderHomes(profile: string) {
  const homes = {
    CODEX_HOME: NodePath.join(profile, ".codex"),
    CLAUDE_CONFIG_DIR: NodePath.join(profile, ".claude"),
  };
  const data = NodePath.join(profile, "userdata");
  const settings = await checkDirectory(data)
    .then(() => readJson(NodePath.join(data, "settings.json")))
    .catch((error: NodeJS.ErrnoException) => {
      if (error.code !== "ENOENT") throw error;
      return undefined;
    });
  if (isObject(settings) && isObject(settings.providerInstances)) {
    for (const instance of Object.values(settings.providerInstances)) {
      if (!isObject(instance) || instance.enabled === false) continue;
      const { config, environment } = instance;
      if (
        (isObject(config) && (config.homePath || config.shadowHomePath)) ||
        (Array.isArray(environment) &&
          environment.some(
            (entry: unknown) =>
              isObject(entry) &&
              (entry.name === "HOME" ||
                entry.name === "CODEX_HOME" ||
                entry.name === "CLAUDE_CONFIG_DIR"),
          ))
      ) {
        throw new Error(
          "T3 cannot use these provider settings in an isolated profile. Use a fresh profile.",
        );
      }
    }
  }
  for (const path of Object.values(homes)) {
    await NodeFSP.mkdir(path, { recursive: true, mode: 0o700 });
    await checkDirectory(path);
  }
  return homes;
}

async function launch(
  root: string,
  runtime: string,
  client: string | undefined,
  signal: AbortSignal,
  deferMacAgents: boolean,
) {
  const profile = NodePath.join(root, "profile");
  const workspace = NodePath.join(root, "Workspace");
  const temp = NodePath.join(root, "tmp");
  await Promise.all(
    [profile, workspace, temp].map((dir) => NodeFSP.mkdir(dir, { recursive: true, mode: 0o700 })),
  );
  // A dedicated profile root can also be supplied without the proof-mode flags.
  const isolated =
    process.env.AGENT_NATIVE_ISOLATED === "1" || !!process.env.AGENT_NATIVE_PROFILE_ROOT;
  const providerHomes = isolated ? await isolatedProviderHomes(profile) : undefined;
  if (
    (process.env.AGENT_NATIVE_LAUNCHER === "1" || process.env.AGENT_NATIVE_PROOF_MODE === "1") &&
    !process.argv.includes("--agent-native-desktop-smoke")
  ) {
    await configureFirstLaunch(
      profile,
      isolated || deferMacAgents ? undefined : () => NodeOS.userInfo(),
    );
  }
  const directory = client ? await NodeFSP.mkdtemp(NodePath.join(temp, "client-")) : runtime;
  const cleanup = async () => {
    if (client) await NodeFSP.rm(directory, { recursive: true, force: true });
  };
  try {
    if (client) {
      // T3 resolves client/ beside the executable. Preserve the verified distribution unchanged.
      await NodeFSP.link(NodePath.join(runtime, "t3"), NodePath.join(directory, "t3"));
      for (const name of ["node_modules", "resource-monitor", "client"]) {
        await NodeFSP.symlink(
          name === "client" ? client : NodePath.join(runtime, name),
          NodePath.join(directory, name),
          "dir",
        );
      }
    }
    const updater = process.versions.electron ? (await import("electron")).autoUpdater : undefined;
    const port = await guestPort(root, NodeFSP, NodeNet, NodePath);
    signal.throwIfAborted();
    const child = NodeChildProcess.spawn(
      NodePath.join(directory, "t3"),
      ["serve", "--no-browser", "--host", host, "--port", String(port)],
      {
        cwd: workspace,
        stdio: ["ignore", "pipe", "pipe"],
        env: {
          HOME: profile,
          ...providerHomes,
          SHELL: "/bin/zsh",
          T3CODE_HOME: profile,
          TMPDIR: temp,
          LANG: "en_US.UTF-8",
          PATH: "/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin",
          T3CODE_LAN: "0",
          T3CODE_TELEMETRY_ENABLED: "0",
          DO_NOT_TRACK: "1",
        },
      },
    );
    let exit: { code: number | null; signal: NodeJS.Signals | null } | undefined;
    let spawnFailure: string | undefined;
    let tail = "";
    const ended = new Promise<void>((resolve) => {
      child.once("exit", (code, signal) => {
        exit = { code, signal };
        resolve();
      });
      child.once("error", (error) => {
        spawnFailure = (error as NodeJS.ErrnoException).code ?? "spawn failed";
        resolve();
      });
    });
    // Updater-controlled quits can bypass the launcher's asynchronous disposal.
    const stopOnExit = () => {
      if (!child.killed) child.kill("SIGTERM");
    };
    updater?.once("before-quit-for-update", stopOnExit);
    process.once("exit", stopOnExit);
    void ended.then(() => {
      updater?.off("before-quit-for-update", stopOnExit);
      process.off("exit", stopOnExit);
    });
    const closed = new Promise<void>((resolve) => child.once("close", () => resolve()));
    const failure = (code: T3LaunchFailure, summary: string) => {
      const facts = [
        spawnFailure
          ? `Could not start (${spawnFailure})`
          : exit?.signal
            ? `Stopped by ${exit.signal}`
            : exit?.code != null
              ? `Exit code ${exit.code}`
              : "",
        sanitizeT3Output(tail, root),
      ].filter(Boolean);
      return new T3LaunchError(code, summary, facts.join("\n"));
    };
    async function shutdown() {
      const grace = AbortSignal.timeout(5000);
      const force = () => child.kill("SIGKILL");
      grace.addEventListener("abort", force, { once: true });
      try {
        child.kill("SIGTERM");
        await ended;
      } finally {
        grace.removeEventListener("abort", force);
      }
    }
    const ready = Promise.withResolvers<string>();
    const deadline = AbortSignal.any([signal, AbortSignal.timeout(60_000)]);
    const cancel = () =>
      ready.reject(
        signal.aborted
          ? new Error("T3 startup was cancelled.")
          : failure("timeout", "T3 took too long to start."),
      );
    deadline.addEventListener("abort", cancel, { once: true });
    void ended.then(async () => {
      // Let the last output arrive before reading it.
      await Promise.race([closed, new Promise((resolve) => setTimeout(resolve, 500))]);
      const owned = /ServerAlreadyRunningError|already owns/i.test(tail);
      ready.reject(
        owned
          ? failure(
              "already-running",
              "Another T3 server is already using this T3 profile. Quit it, then try again.",
            )
          : failure("exited", "T3 stopped before it finished starting."),
      );
    });
    const listen = (stream: NodeJS.ReadableStream) => {
      let buffer = "";
      const parse = (chunk: Buffer) => {
        tail = (tail + chunk.toString()).slice(-4096);
        buffer = (buffer + chunk.toString()).slice(-32768).replace(/\x1b\[[0-9;]*m/g, "");
        const value = /(?:^|\n)Pairing URL: (http:\/\/127\.0\.0\.1:\d+\/pair#token=\S+)\r?\n/.exec(
          buffer,
        )?.[1];
        if (value?.startsWith(`http://${host}:${port}/`)) ready.resolve(value);
      };
      stream.on("data", parse);
      return () => {
        buffer = "";
        stream.off("data", parse);
        stream.resume();
      };
    };
    const stdout = listen(child.stdout);
    const stderr = listen(child.stderr);
    try {
      const url = await ready.promise;
      return {
        url,
        async phoneSession() {
          const { stdout } = await execFile(
            NodePath.join(directory, "t3"),
            [
              "auth",
              "session",
              "issue",
              "--ttl",
              "2h",
              "--token-only",
              "--label",
              "Agent Native phone",
              "--scope",
              "orchestration:read",
              "--scope",
              "orchestration:operate",
              "--scope",
              "filesystem:read",
              "--scope",
              "terminal:read",
              "--scope",
              "preview:operate",
            ],
            {
              cwd: workspace,
              env: { HOME: profile, T3CODE_HOME: profile, PATH: process.env.PATH },
              timeout: 15000,
            },
          );
          const bearer = stdout.trim();
          if (!bearer || /\s/.test(bearer)) throw new Error("Could not connect to T3");
          return { port, bearer, ended };
        },
        clientDir: client,
        shutdown: async () => {
          await shutdown();
          await cleanup();
        },
        ended,
        alive: () => child.exitCode === null && child.signalCode === null,
      };
    } catch (error) {
      await shutdown();
      throw error;
    } finally {
      deadline.removeEventListener("abort", cancel);
      stdout();
      stderr();
    }
  } catch (error) {
    await cleanup();
    throw error;
  }
}

// The standalone guest runs in serve mode, outside DesktopBackendPool. Read only
// activity flags in its own profile when an automatic restart is being considered.
export function guestWorkActive(root: string): boolean {
  try {
    const db = new NodeSqlite.DatabaseSync(
      NodePath.join(root, "profile", "userdata", "statev2.sqlite"),
      { readOnly: true },
    );
    try {
      return (
        db
          .prepare(`
        SELECT EXISTS (
          SELECT 1 FROM orchestration_v2_projection_runs
          WHERE status IN ('queued','preparing','starting','running','waiting')
        ) OR EXISTS (
          SELECT 1 FROM orchestration_v2_projection_runtime_requests WHERE status IN ('pending','waiting')
        ) OR EXISTS (
          SELECT 1 FROM orchestration_v2_projection_turn_items
          WHERE type IN ('secret_request','link_request') AND status = 'waiting'
        ) OR EXISTS (
          SELECT 1 FROM orchestration_v2_projection_turn_items
          WHERE type IN ('command_execution','dynamic_tool','subagent')
            AND status IN ('pending','running','waiting')
        ) OR EXISTS (
          SELECT 1 FROM orchestration_v2_projection_provider_threads
          WHERE json_array_length(payload_json, '$.pendingBackgroundTasks') > 0
        ) AS busy
      `)
          .get()?.busy !== 0
      );
    } finally {
      db.close();
    }
  } catch {
    // A starting, locked or incompatible guest cannot confirm it is idle.
    return true;
  }
}

export type T3OpenOptions = {
  readonly phone?: boolean;
  readonly retryStartup?: boolean;
  readonly deferMacAgents?: boolean;
};

export function createT3Host(
  root: string,
  spec: T3RuntimeSpec = t3Guest,
  legacyPins: readonly T3RuntimePin[] = [legacyT3RuntimePin],
  onDownload?: (active: boolean) => void,
) {
  const base = NodePath.resolve(root);
  const runtimeBase = NodePath.join(base, "runtime");
  let current: (Awaited<ReturnType<typeof launch>> & { runtimeVersion: string }) | undefined;
  let desktopOpen = false;
  const phoneViews = new Set<symbol>();
  let idleRecheckTimer: ReturnType<typeof setInterval> | undefined;
  let lifetime = new AbortController();
  let pending = Promise.resolve();
  function clearIdleRecheck() {
    if (idleRecheckTimer) {
      clearInterval(idleRecheckTimer);
      idleRecheckTimer = undefined;
    }
  }
  function scheduleIdleRecheck(active: NonNullable<typeof current>) {
    if (idleRecheckTimer) return;
    // oxlint-disable-next-line effecttsgo/global-timers -- Rechecks guest idle state after the last phone view releases during active work.
    idleRecheckTimer = setInterval(() => {
      void serial(async () => {
        if (current !== active || desktopOpen || phoneViews.size > 0 || !active.alive()) {
          clearIdleRecheck();
          return;
        }
        if (!guestWorkActive(base)) {
          clearIdleRecheck();
          await shutdown();
        }
      });
    }, 5_000);
    idleRecheckTimer.unref();
  }
  function serial<T>(work: () => Promise<T>) {
    const next = pending.then(work);
    pending = next.then(
      () => {},
      () => {},
    );
    return next;
  }
  async function shutdown() {
    clearIdleRecheck();
    const running = current;
    current = undefined;
    if (running) await running.shutdown();
  }
  async function findLegacyRuntime(signal: AbortSignal) {
    for (const pin of legacyPins) {
      if (pin.version === spec.version) continue;
      const runtime = await verifyInstalledRuntime(runtimeBase, pin, signal);
      if (runtime) return { runtime, pin };
    }
    return undefined;
  }
  async function findFallbackRuntime(signal: AbortSignal) {
    const installed = await readInstalledRuntimes(runtimeBase);
    if (installed) {
      for (const candidate of [installed.active, installed.previous]) {
        if (!candidate || candidate.version === spec.version) continue;
        const runtime = await verifyInstalledRuntime(runtimeBase, candidate, signal);
        if (runtime) return { runtime, pin: candidate };
      }
    }
    return findLegacyRuntime(signal);
  }
  async function recordActiveRuntime(signal: AbortSignal) {
    const existing = await readInstalledRuntimes(runtimeBase);
    const active: T3RuntimePin = {
      version: spec.version,
      executableHash: spec.executableHash,
      clientHash: spec.clientHash,
    };
    let previous =
      existing?.active.version && existing.active.version !== spec.version
        ? existing.active
        : existing?.previous && existing.previous.version !== spec.version
          ? existing.previous
          : undefined;
    if (!previous && !existing) {
      previous = (await findLegacyRuntime(signal))?.pin;
    }
    await writeInstalledRuntimes(runtimeBase, {
      active,
      ...(previous ? { previous } : {}),
    }).catch(() => {});
    const keep = new Set<string>([active.version, ...(previous ? [previous.version] : [])]);
    await pruneOldRuntimes(runtimeBase, keep);
  }
  return {
    workActive: () => !!current?.alive() && (phoneViews.size > 0 || guestWorkActive(base)),
    activeVersion(): string | undefined {
      return current?.alive() ? current.runtimeVersion : undefined;
    },
    // A prerequisite Get must not start, replace or stop the user's T3 guest.
    install(signal: AbortSignal, beforePublish: () => void) {
      return serial(async () => {
        signal.throwIfAborted();
        if (current?.alive()) return current.runtimeVersion;
        await runtimeFor(base, spec, signal, beforePublish, onDownload);
        return spec.version;
      });
    },
    async phoneSession(clientDir: string) {
      await this.open(clientDir, { phone: true });
      return serial(async () => {
        const active = current;
        if (!active?.alive()) throw new Error("T3 closed");
        const view = Symbol();
        const release = () => {
          if (!phoneViews.delete(view)) return;
          void serial(async () => {
            if (!desktopOpen && !phoneViews.size && current === active) {
              if (!guestWorkActive(base)) await shutdown();
              else scheduleIdleRecheck(active);
            }
          });
        };
        clearIdleRecheck();
        phoneViews.add(view);
        try {
          return { ...(await active.phoneSession()), release };
        } catch (error) {
          release();
          throw error;
        }
      });
    },
    open(
      clientDir?: string,
      { phone = false, deferMacAgents = false }: T3OpenOptions = {},
    ): Promise<string> {
      const { signal } = lifetime;
      return serial(async () => {
        signal.throwIfAborted();
        if (
          HostProcess.Platform.defaultValue() !== "darwin" ||
          HostProcess.Architecture.defaultValue() !== "arm64"
        )
          throw new Error("T3 requires an Apple silicon Mac.");
        if (
          clientDir !== undefined &&
          (!NodePath.isAbsolute(clientDir) ||
            !(
              await NodeFSP.lstat(NodePath.join(clientDir, "index.html")).catch(() => undefined)
            )?.isFile())
        )
          throw new Error("Expected a built T3 web client.");
        if (!phone) desktopOpen = true;
        clearIdleRecheck();
        if (current?.alive() && (phone || current.clientDir === clientDir)) return current.url;
        if (current?.alive() && phoneViews.size)
          throw new Error("Close T3 on your phone before switching versions.");

        const existingMeta = await readInstalledRuntimes(runtimeBase);
        const alreadyVerifiedActive = existingMeta?.active.version === spec.version;
        let runtime: string;
        let runtimeVersion = spec.version;
        let usingFallback = false;
        try {
          runtime = await runtimeFor(base, spec, signal, undefined, onDownload);
        } catch (primaryError) {
          if (signal.aborted) throw primaryError;
          const fallback = await findFallbackRuntime(signal);
          if (!fallback) throw primaryError;
          runtime = fallback.runtime;
          runtimeVersion = fallback.pin.version;
          usingFallback = true;
        }

        signal.throwIfAborted();
        await shutdown();

        const start = async (runtimePath: string) => {
          try {
            return await launch(base, runtimePath, clientDir, signal, deferMacAgents);
          } catch (error) {
            if (
              signal.aborted ||
              !(error instanceof T3LaunchError) ||
              error.code !== "already-running"
            )
              throw error;
            if (phone || !(await recoverDetachedOwner(base, signal))) throw error;
            return launch(base, runtimePath, clientDir, signal, deferMacAgents);
          }
        };
        let running: Awaited<ReturnType<typeof launch>>;
        try {
          running = await start(runtime);
        } catch (launchError) {
          if (
            signal.aborted ||
            usingFallback ||
            alreadyVerifiedActive ||
            (launchError instanceof T3LaunchError && launchError.code === "already-running")
          )
            throw launchError;
          const fallback = await findFallbackRuntime(signal);
          if (!fallback) throw launchError;
          try {
            running = await start(fallback.runtime);
          } catch {
            throw launchError;
          }
          await NodeFSP.rm(runtime, { recursive: true, force: true }).catch(() => {});
          runtimeVersion = fallback.pin.version;
          usingFallback = true;
        }

        const active = { ...running, runtimeVersion };
        current = active;
        const untrack = trackLocalModWork(() => active.alive() && guestWorkActive(base));
        void active.ended.then(untrack);
        if (!usingFallback) await recordActiveRuntime(signal);
        void active.ended.then(() =>
          serial(async () => {
            if (current === active) await shutdown();
            else clearIdleRecheck();
          }),
        );
        return active.url;
      });
    },
    removeRuntime() {
      return serial(async () => {
        const directory = await checkDirectory(runtimeBase).catch(
          (error: NodeJS.ErrnoException) => {
            if (error.code !== "ENOENT") throw error;
          },
        );
        if (!directory) return;
        if (current || (await detachedOwner(base))) throw new Error("T3 is still running.");
        const installed = await readInstalledRuntimes(directory);
        const pins = [spec, ...legacyPins, installed?.active, installed?.previous];
        for (const pin of pins) {
          if (pin)
            await NodeFSP.rm(NodePath.join(directory, pin.version), {
              recursive: true,
              force: true,
            });
        }
        await NodeFSP.rm(NodePath.join(directory, "installed.json"), { force: true });
      });
    },
    stop(): Promise<void> {
      desktopOpen = false;
      if (phoneViews.size) return Promise.resolve();
      lifetime.abort();
      lifetime = new AbortController();
      return serial(shutdown);
    },
  };
}
