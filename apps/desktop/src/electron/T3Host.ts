// @effect-diagnostics nodeBuiltinImport:off -- The standalone release needs a real executable, adjacent assets and lifecycle signals.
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

export const version = "0.1.16-nightly.20261212.6106";
const release = `https://github.com/pingdotgg/t3code/releases/download/v${version}/t3-${version}-darwin-arm64.tar.gz`;
const archiveHash = "25fcafa2901be445d1c2efa59d314ba90fee2696c258000a9e534c281083dba6";
const executableHash = "c0532e6d0cde76c545d8de978a315c93594b3060a64f28bb18fc637c2642340f";
const clientHash = "4ae2c9d21585ba2420f235a572edf686e1a9be56af3cf560e98b5437947b041f";
const host = "127.0.0.1";
const execFile = NodeUtil.promisify(NodeChildProcess.execFile);

async function verify(path: string, expected: string, signal: AbortSignal) {
  if (!(await NodeFSP.lstat(path)).isFile()) throw new Error("Invalid T3 Code release file.");
  const hash = NodeCrypto.createHash("sha256");
  await NodeStreamPromises.pipeline(NodeFS.createReadStream(path), hash, { signal });
  if (hash.digest("hex") !== expected) throw new Error("T3 Code SHA-256 mismatch.");
}

async function runtimeFor(root: string, signal: AbortSignal) {
  const base = NodePath.join(root, "runtime");
  const runtime = NodePath.join(base, version);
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
      const response = await fetch(release, {
        credentials: "omit",
        signal: AbortSignal.any([signal, AbortSignal.timeout(180_000)]),
      });
      if (!response.ok || !response.body)
        throw new Error(`T3 Code download failed (${response.status}).`);
      let bytes = 0;
      await NodeStreamPromises.pipeline(
        response.body,
        async function* (chunks) {
          for await (const chunk of chunks) {
            bytes += chunk.byteLength;
            if (bytes > 176_941_164) throw new Error("T3 Code archive too large.");
            yield chunk;
          }
        },
        NodeFS.createWriteStream(archive, { flags: "wx", mode: 0o600 }),
        { signal },
      );
      await verify(archive, archiveHash, signal);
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
  } else if (!cached.isDirectory()) throw new Error("Invalid T3 Code runtime directory.");
  await Promise.all([
    verify(NodePath.join(runtime, "t3"), executableHash, signal),
    verify(NodePath.join(runtime, "client", "index.html"), clientHash, signal),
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
        else reject(new Error("No local T3 Code port available."));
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
) {
  const profile = NodePath.join(root, "profile");
  const workspace = NodePath.join(root, "Workspace");
  const temp = NodePath.join(root, "tmp");
  await Promise.all(
    [profile, workspace, temp].map((dir) => NodeFSP.mkdir(dir, { recursive: true, mode: 0o700 })),
  );
  if (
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
    const cancel = () => ready.reject(new Error("T3 Code startup was cancelled or timed out."));
    deadline.addEventListener("abort", cancel, { once: true });
    void ended.then(() => ready.reject(new Error("T3 Code exited before startup.")));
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

export function createT3Host(root: string) {
  const base = NodePath.resolve(root);
  let current: Awaited<ReturnType<typeof launch>> | undefined;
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
  return {
    open(clientDir?: string): Promise<string> {
      const { signal } = lifetime;
      return serial(async () => {
        signal.throwIfAborted();
        if (
          HostProcess.Platform.defaultValue() !== "darwin" ||
          HostProcess.Architecture.defaultValue() !== "arm64"
        )
          throw new Error("T3 Code requires an Apple silicon Mac.");
        if (
          clientDir !== undefined &&
          (!NodePath.isAbsolute(clientDir) ||
            !(
              await NodeFSP.lstat(NodePath.join(clientDir, "index.html")).catch(() => undefined)
            )?.isFile())
        )
          throw new Error("Expected a built T3 Code web client.");
        if (current?.alive() && current.clientDir === clientDir) return current.url;
        const runtime = await runtimeFor(base, signal);
        signal.throwIfAborted();
        await shutdown();
        const running = await launch(base, runtime, clientDir, signal);
        current = running;
        void running.ended.then(() =>
          serial(async () => {
            if (current === running) await shutdown();
          }),
        );
        return running.url;
      });
    },
    stop(): Promise<void> {
      lifetime.abort();
      lifetime = new AbortController();
      return serial(shutdown);
    },
  };
}
