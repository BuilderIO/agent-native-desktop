// @effect-diagnostics nodeBuiltinImport:off -- The standalone release needs a real executable, adjacent assets and lifecycle signals.
import * as NodeSqlite from "node:sqlite";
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

async function verify(path: string, expected: string, signal: AbortSignal) {
  if (!(await NodeFSP.lstat(path)).isFile()) throw new Error("Invalid T3 release file.");
  const hash = NodeCrypto.createHash("sha256");
  await NodeStreamPromises.pipeline(NodeFS.createReadStream(path), hash, { signal });
  if (hash.digest("hex") !== expected) throw new Error("T3 SHA-256 mismatch.");
}

async function verifyInstalledRuntime(base: string, pin: T3RuntimePin, signal: AbortSignal) {
  const runtime = NodePath.join(base, pin.version);
  const info = await NodeFSP.lstat(runtime).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== "ENOENT") throw error;
    return undefined;
  });
  if (!info?.isDirectory()) return undefined;
  try {
    await Promise.all([
      verify(NodePath.join(runtime, "t3"), pin.executableHash, signal),
      verify(NodePath.join(runtime, "client", "index.html"), pin.clientHash, signal),
    ]);
    return runtime;
  } catch {
    return undefined;
  }
}

async function runtimeFor(root: string, spec: T3RuntimeSpec, signal: AbortSignal) {
  const base = NodePath.join(root, "runtime");
  const runtime = NodePath.join(base, spec.version);
  await NodeFSP.mkdir(base, { recursive: true, mode: 0o700 });
  const cached = await NodeFSP.lstat(runtime).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== "ENOENT") throw error;
    return undefined;
  });
  if (!cached) {
    const staging = await NodeFSP.mkdtemp(NodePath.join(base, ".install-"));
    try {
      const archive = NodePath.join(staging, "release.tar.gz");
      // @effect-diagnostics-next-line globalFetch:off -- Public release download without Electron cookies.
      const response = await fetch(spec.archive, {
        credentials: "omit",
        signal: AbortSignal.any([signal, AbortSignal.timeout(180_000)]),
      });
      if (!response.ok || !response.body)
        throw new Error(`T3 download failed (${response.status}).`);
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
      await verify(archive, spec.archiveHash, signal);
      await execFile("/usr/bin/tar", ["-xf", archive, "--strip-components=1", "-C", staging], {
        signal,
        timeout: 90_000,
        env: { PATH: "/usr/bin:/bin" },
      });
      await NodeFSP.unlink(archive);
      await NodeFSP.rename(staging, runtime);
    } finally {
      await NodeFSP.rm(staging, { recursive: true, force: true });
    }
  } else if (!cached.isDirectory()) throw new Error("Invalid T3 runtime directory.");
  await Promise.all([
    verify(NodePath.join(runtime, "t3"), spec.executableHash, signal),
    verify(NodePath.join(runtime, "client", "index.html"), spec.clientHash, signal),
  ]);
  return runtime;
}

// The CLI rejects port zero. Get an unused loopback port without claiming the user's normal T3 port.
function loopbackPort() {
  return new Promise<number>((resolve, reject) => {
    const socket = NodeNet.createServer();
    socket.once("error", reject);
    socket.listen(0, host, () => {
      const address = socket.address();
      socket.close(() => {
        if (address && typeof address !== "string") resolve(address.port);
        else reject(new Error("No local T3 port available."));
      });
    });
  });
}

// Only a new T3 profile may be seeded. T3 owns all subsequent provider settings.
export async function configureFirstLaunch(
  profile: string,
  choose: () => Promise<boolean>,
  account: () => { homedir: string; username: string; shell: string | null },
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
  if (!(await choose())) return;
  const { homedir, username, shell } = account();
  const environment = [
    { name: "HOME", value: homedir },
    { name: "USER", value: username },
    { name: "LOGNAME", value: username },
    { name: "SHELL", value: shell || "/bin/zsh" },
  ];
  const providerInstances = {
    codex: {
      driver: "codex",
      enabled: true,
      environment,
      config: { homePath: NodePath.join(homedir, ".codex") },
    },
    claudeAgent: { driver: "claudeAgent", enabled: true, environment },
  };
  await NodeFSP.mkdir(dir, { mode: 0o700 });
  await NodeFSP.writeFile(
    file,
    JSON.stringify({ providerInstances, defaultRuntimeMode: "approval-required" }),
    { flag: "wx", mode: 0o600 },
  );
}

async function offerAgents() {
  const { dialog } = await import("electron");
  const result = await dialog.showMessageBox({
    type: "question",
    message: "Use Claude and Codex on this Mac?",
    detail:
      "T3 can use your installed agents, sign-ins and tools. Your chats stay in a separate T3 profile. You can change this in T3 Settings under Providers.",
    buttons: ["Use Mac agents", "Set up later"],
    cancelId: 1,
    defaultId: 0,
  });
  return result.response === 0;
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
  if (
    !deferMacAgents &&
    (process.env.AGENT_NATIVE_LAUNCHER === "1" ||
      (process.env.AGENT_NATIVE_PROOF_MODE === "1" && process.env.AGENT_NATIVE_ISOLATED !== "1")) &&
    !process.argv.includes("--agent-native-desktop-smoke")
  ) {
    await configureFirstLaunch(profile, offerAgents, () => NodeOS.userInfo());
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
    const port = await loopbackPort();
    signal.throwIfAborted();
    const child = NodeChildProcess.spawn(
      NodePath.join(directory, "t3"),
      ["serve", "--no-browser", "--host", host, "--port", String(port)],
      {
        cwd: workspace,
        stdio: ["ignore", "pipe", "pipe"],
        env: {
          HOME: profile,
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
    const ended = new Promise<void>((resolve) => {
      child.once("exit", () => resolve());
      child.once("error", () => resolve());
    });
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
    const cancel = () => ready.reject(new Error("T3 startup was cancelled or timed out."));
    deadline.addEventListener("abort", cancel, { once: true });
    void ended.then(() => ready.reject(new Error("T3 exited before startup.")));
    const listen = (stream: NodeJS.ReadableStream) => {
      let buffer = "";
      const parse = (chunk: Buffer) => {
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
function guestWorkActive(root: string): boolean {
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
          WHERE status IN ('preparing','starting','running','waiting')
        ) OR EXISTS (
          SELECT 1 FROM orchestration_v2_projection_runtime_requests WHERE status IN ('pending','waiting')
        ) OR EXISTS (
          SELECT 1 FROM orchestration_v2_projection_turn_items
          WHERE type IN ('secret_request','link_request') AND status = 'waiting'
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

export function createT3Host(
  root: string,
  spec: T3RuntimeSpec = t3Guest,
  legacyPins: readonly T3RuntimePin[] = [legacyT3RuntimePin],
) {
  const base = NodePath.resolve(root);
  const runtimeBase = NodePath.join(base, "runtime");
  let current: (Awaited<ReturnType<typeof launch>> & { runtimeVersion: string }) | undefined;
  let lifetime = new AbortController();
  let pending = Promise.resolve();
  function serial<T>(work: () => Promise<T>) {
    const next = pending.then(work);
    pending = next.then(
      () => {},
      () => {},
    );
    return next;
  }
  async function shutdown() {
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
    activeVersion(): string | undefined {
      return current?.alive() ? current.runtimeVersion : undefined;
    },
    open(clientDir?: string, deferMacAgents = false): Promise<string> {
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
        if (current?.alive() && current.clientDir === clientDir) return current.url;

        const existingMeta = await readInstalledRuntimes(runtimeBase);
        const alreadyVerifiedActive = existingMeta?.active.version === spec.version;
        let runtime: string;
        let runtimeVersion = spec.version;
        let usingFallback = false;
        try {
          runtime = await runtimeFor(base, spec, signal);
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

        let running: Awaited<ReturnType<typeof launch>>;
        try {
          running = await launch(base, runtime, clientDir, signal, deferMacAgents);
        } catch (launchError) {
          if (signal.aborted || usingFallback || alreadyVerifiedActive) throw launchError;
          const fallback = await findFallbackRuntime(signal);
          if (!fallback) throw launchError;
          try {
            running = await launch(base, fallback.runtime, clientDir, signal, deferMacAgents);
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
          }),
        );
        return active.url;
      });
    },
    stop(): Promise<void> {
      lifetime.abort();
      lifetime = new AbortController();
      return serial(shutdown);
    },
  };
}
