// oxlint-disable effecttsgo/node-builtin-import -- Docker and the private stream socket belong to the desktop main process.
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodeNet from "node:net";
import * as NodePath from "node:path";
import * as NodeTimersPromises from "node:timers/promises";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { supportsImmich } from "@t3tools/shared/localWebApps";
import { compareSemverVersions, parseSemver } from "@t3tools/shared/semver";

export const IMMICH_VERSION = "3.4.3";
const image =
  "ghcr.io/immich-app/immich-server@sha256:28d427a66d98fd2812211fb596639eab213d3450472b458601cf8de8d2e81440";
const mlImage =
  "ghcr.io/immich-app/immich-machine-learning@sha256:a8a8c972335745250e80b45d4bbaa5f011c3d66f17729f4ecb0ce9147d07525d";
const volumes = ["library", "database", "queue", "private"];
// Downloaded search and face models. A replaceable cache, so it is not part of the library.
const modelVolume = "models";
const owner = "com.agent-native.immich.library";
const passwordFile = "/private/database";
const databaseSecret = "private:/private:ro";
const mlEnvironment = { MACHINE_LEARNING_MODEL_REVISION: "v2", HF_HUB_DISABLE_TELEMETRY: "1" };
// The models Immich's default settings name. Loading them once downloads them.
const preload = {
  MACHINE_LEARNING_PRELOAD__CLIP__TEXTUAL: "ViT-B-32__openai",
  MACHINE_LEARNING_PRELOAD__CLIP__VISUAL: "ViT-B-32__openai",
  MACHINE_LEARNING_PRELOAD__FACIAL_RECOGNITION__DETECTION: "buffalo_l",
  MACHINE_LEARNING_PRELOAD__FACIAL_RECOGNITION__RECOGNITION: "buffalo_l",
  MACHINE_LEARNING_PRELOAD__OCR__DETECTION: "PP-OCRv5_mobile",
  MACHINE_LEARNING_PRELOAD__OCR__RECOGNITION: "PP-OCRv5_mobile",
};
const mlHealthcheck = (retries: number) => ({
  test: ["CMD", "python3", "healthcheck.py"],
  interval: "5s",
  retries,
});

// Each launch gets fresh containers and a private network. Only the explicitly owned
// volumes survive. The database secret is created and read entirely inside that network.
// Only the one-off model download can reach the internet, and it never sees the library.
export function immichCompose(library: string) {
  if (!/^an-immich-[a-f0-9]{32}$/.test(library)) throw new Error("Invalid Immich library.");
  const initialized = { condition: "service_completed_successfully" };
  const healthy = { condition: "service_healthy" };
  return {
    networks: { default: { internal: true }, download: {} },
    volumes: Object.fromEntries(
      [...volumes, modelVolume].map((name) => [
        name,
        { external: true, name: library + "-" + name },
      ]),
    ),
    configs: {
      settings: {
        content: JSON.stringify({
          newVersionCheck: { enabled: false },
          passkey: { enabled: false },
        }),
      },
    },
    services: {
      setup: {
        image,
        entrypoint: ["node", "-e"],
        command: [
          `const fs = require("node:fs");
          const file = "${passwordFile}";
          if (!fs.existsSync(file)) {
            fs.writeFileSync(file, require("node:crypto").randomBytes(32).toString("hex"), { flag: "wx", mode: 0o600 });
          }
          if (!fs.statSync(file).size) process.exit(1);`,
        ],
        tmpfs: ["/data"],
        volumes: ["private:/private"],
      },
      database: {
        container_name: library + "-postgres",
        image:
          "ghcr.io/immich-app/postgres:14-vectorchord0.4.3-pgvectors0.2.0@sha256:bcf63357191b76a916ae5eb93464d65c07511da41e3bf7a8416db519b40b1c23",
        depends_on: { setup: initialized },
        environment: {
          POSTGRES_PASSWORD_FILE: passwordFile,
          POSTGRES_DB: "immich",
          POSTGRES_USER: "postgres",
          POSTGRES_INITDB_ARGS: "--data-checksums",
        },
        shm_size: "128mb",
        volumes: ["database:/var/lib/postgresql/data", databaseSecret],
        healthcheck: {
          test: ["CMD", "pg_isready", "-h", "127.0.0.1", "-U", "postgres", "-d", "immich"],
          interval: "3s",
          retries: 40,
        },
      },
      redis: {
        image:
          "docker.io/valkey/valkey:9@sha256:418652cfb58ef879d4978c33553735d7147016032d5aefaa14c828e611eb9dfd",
        volumes: ["queue:/data"],
        healthcheck: { test: ["CMD-SHELL", "redis-cli ping | grep -q PONG"], interval: "3s" },
      },
      models: {
        image: mlImage,
        profiles: ["models"],
        networks: ["download"],
        logging: { driver: "none" },
        environment: {
          ...mlEnvironment,
          ...preload,
          IMMICH_HOST: "127.0.0.1",
          MACHINE_LEARNING_WORKER_TIMEOUT: "1800",
        },
        volumes: ["models:/cache"],
        healthcheck: mlHealthcheck(360),
      },
      // The server finds it under this name.
      "immich-machine-learning": {
        image: mlImage,
        logging: { driver: "none" },
        environment: mlEnvironment,
        volumes: ["models:/cache"],
        healthcheck: mlHealthcheck(60),
      },
      server: {
        image,
        logging: { driver: "none" },
        depends_on: { database: healthy, redis: healthy, "immich-machine-learning": healthy },
        environment: {
          IMMICH_HOST: "127.0.0.1",
          IMMICH_CONFIG_FILE: "/settings.json",
          DB_PASSWORD_FILE: passwordFile,
        },
        configs: [{ source: "settings", target: "/settings.json" }],
        volumes: ["library:/data", databaseSecret],
        healthcheck: {
          test: [
            "CMD",
            "node",
            "-e",
            `fetch("http://127.0.0.1:2283/api/server/ping").then(r => process.exit(r.ok ? 0 : 1))`,
          ],
          interval: "5s",
          retries: 36,
        },
      },
    },
  };
}

export async function immichDirectory(path: string) {
  await NodeFSP.mkdir(path, { recursive: true, mode: 0o700 });
  if (!(await NodeFSP.lstat(path)).isDirectory()) throw new Error("Invalid Immich folder.");
  return NodeFSP.realpath(path);
}

async function libraryId(root: string) {
  const file = NodePath.join(root, "library-id");
  const id = "an-immich-" + NodeCrypto.randomUUID().replaceAll("-", "");
  try {
    await NodeFSP.writeFile(file, id, { flag: "wx", mode: 0o600 });
    return id;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    if (!(await NodeFSP.lstat(file)).isFile()) {
      throw new Error("Invalid Immich library.", { cause: error });
    }
    return NodeFSP.readFile(file, "utf8");
  }
}

const dockerRequired =
  "Immich needs a running local Docker Engine and Docker Compose 2.23.1 or newer.";

export function immichSupportedOnHost() {
  return supportsImmich(
    HostProcess.Platform.defaultValue(),
    HostProcess.Architecture.defaultValue(),
  );
}

export async function localImmichDocker(root: string) {
  if (!immichSupportedOnHost()) {
    throw new Error("Immich is available on x64 Linux.");
  }
  const home = await immichDirectory(NodePath.join(root, "runtime"));
  const paths = ["/usr/local/bin", "/usr/bin"];
  const executables = await Promise.all(
    paths.map(async (path) => {
      const file = NodePath.join(path, "docker");
      return NodeFSP.access(file, NodeFSP.constants.X_OK).then(
        () => file,
        () => undefined,
      );
    }),
  );
  const binary = executables.find(Boolean) ?? "";
  if (!binary) throw new Error(dockerRequired);
  const local = "/var/run/docker.sock";
  if (!(await NodeFSP.stat(local).catch(() => undefined))?.isSocket()) {
    throw new Error(dockerRequired);
  }
  // Explicit anonymous registry entries stop the CLI from selecting a host credential helper.
  const config = {
    auths: { "ghcr.io": {}, "https://index.docker.io/v1/": {} },
  };
  const temp = NodePath.join(home, NodeCrypto.randomUUID());
  await NodeFSP.writeFile(temp, JSON.stringify(config), { flag: "wx", mode: 0o600 });
  await NodeFSP.rename(temp, NodePath.join(home, "config.json"));
  const options = {
    cwd: home,
    env: {
      HOME: home,
      DOCKER_CONFIG: home,
      DOCKER_HOST: "unix://" + local,
      COMPOSE_DISABLE_ENV_FILE: "1",
      PATH: [...paths, "/bin"].join(":"),
    },
  };
  function run(args: string[], signal?: AbortSignal, input?: string, timeout = 900_000) {
    return new Promise<string>((resolve, reject) => {
      const child = NodeChildProcess.execFile(
        binary,
        args,
        {
          ...options,
          signal,
          timeout,
          maxBuffer: 1024 * 1024,
          encoding: "utf8",
        },
        (error, stdout) => {
          if (error) reject(signal?.reason ?? new Error(dockerRequired));
          else resolve(stdout.trim());
        },
      );
      child.stdin?.on("error", () => {});
      child.stdin?.end(input);
    });
  }
  return {
    run,
    stream: (args: string[]) =>
      NodeChildProcess.spawn(binary, args, { ...options, stdio: ["pipe", "pipe", "ignore"] }),
  };
}

type Engine = Awaited<ReturnType<typeof localImmichDocker>>;

async function project(base: string, signal: AbortSignal) {
  const root = await immichDirectory(base);
  const library = await libraryId(root);
  const config = JSON.stringify(immichCompose(library));
  const engine = await localImmichDocker(root);
  const version = await engine.run(["compose", "version", "--short"], signal);
  if (!parseSemver(version) || compareSemverVersions(version, "2.23.1") < 0) {
    throw new Error(dockerRequired);
  }
  await engine.run(["version", "--format", "{{.Server.Version}}"], signal);
  const name = "an-immich-run-" + NodeCrypto.randomUUID();
  const compose = (args: string[], signal?: AbortSignal, timeout?: number) =>
    engine.run(
      ["compose", "--project-name", name, "--file", "-", ...args],
      signal,
      config,
      timeout,
    );
  return { root, library, compose, engine };
}

// Registries sometimes answer "not found" for a pinned image that is there a moment later.
export async function retryDownload<T>(
  download: () => Promise<T>,
  signal: AbortSignal,
  wait = 3000,
) {
  for (let attempt = 1; ; attempt++) {
    try {
      return await download();
    } catch (error) {
      signal.throwIfAborted();
      if (attempt === 5) throw error;
      await NodeTimersPromises.setTimeout(attempt * wait, undefined, { signal });
    }
  }
}

// Nothing is contacted when every image is already on this computer.
const pullImages = ({ compose }: Awaited<ReturnType<typeof project>>, signal: AbortSignal) =>
  retryDownload(() => compose(["pull", "--quiet", "--policy", "missing"], signal), signal);

// Runs on Get and again on Open, so a library from an older install gets the models too.
async function fetchModels(
  { root, library, compose, engine }: Awaited<ReturnType<typeof project>>,
  signal: AbortSignal,
) {
  const volume = library + "-" + modelVolume;
  const listed = () =>
    engine.run(
      [
        "volume",
        "ls",
        "--filter",
        "name=^" + volume + "$",
        "--format",
        '{{.Name}}:{{.Label "' + owner + '"}}',
      ],
      signal,
    );
  const before = await listed();
  if (before && before !== volume + ":" + library) {
    throw new Error("Immich could not verify the library volumes. Check your local Docker engine.");
  }
  const marker = NodePath.join(root, "models-ready");
  const ready = await NodeFSP.readFile(marker, "utf8").catch((error: NodeJS.ErrnoException) => {
    if (error.code !== "ENOENT") throw error;
    return undefined;
  });
  if (before && ready === IMMICH_VERSION) return;
  if (!before) {
    await engine.run(["volume", "create", "--label", owner + "=" + library, volume], signal);
  }
  try {
    await retryDownload(
      () =>
        compose(
          [
            "--profile",
            "models",
            "up",
            "--detach",
            "--quiet-pull",
            "--wait",
            "--wait-timeout",
            "1800",
            "--pull",
            "missing",
            "models",
          ],
          signal,
          1_900_000,
        ),
      signal,
    );
  } catch (error) {
    signal.throwIfAborted();
    throw new Error(
      "Immich could not download its search and face models. Check your internet connection and try again.",
      { cause: error },
    );
  } finally {
    await compose(["--profile", "models", "down", "--timeout", "5"]);
  }
  await NodeFSP.writeFile(marker, IMMICH_VERSION, { mode: 0o600 });
}

export async function installImmich(base: string, signal: AbortSignal, beforePublish?: () => void) {
  signal.throwIfAborted();
  const runtime = await project(base, signal);
  await pullImages(runtime, signal);
  await fetchModels(runtime, signal);
  signal.throwIfAborted();
  beforePublish?.();
  return IMMICH_VERSION;
}

export function missingImmichVolumes(library: string, output: string, initialized: boolean) {
  const listed = new Map(
    output.split("\n").map((row) => {
      const [name, label] = row.split(":");
      return [name, label] as const;
    }),
  );
  return volumes
    .map((name) => library + "-" + name)
    .filter((name) => {
      if (listed.get(name) === library) return false;
      if (initialized || listed.has(name)) {
        throw new Error(
          "Immich could not verify the library volumes. Check your local Docker engine.",
        );
      }
      return true;
    });
}

async function prepareVolumes(
  { root, library, engine }: Awaited<ReturnType<typeof project>>,
  signal: AbortSignal,
) {
  const marker = NodePath.join(root, "library-ready");
  const initialized = await NodeFSP.readFile(marker, "utf8").catch(
    (error: NodeJS.ErrnoException) => {
      if (error.code !== "ENOENT") throw error;
      return undefined;
    },
  );
  if (initialized !== undefined && initialized !== library)
    throw new Error("Immich library mismatch.");
  const inspect = async () => {
    const output = await engine.run(
      [
        "volume",
        "ls",
        "--filter",
        "name=^" + library + "-",
        "--format",
        '{{.Name}}:{{.Label "' + owner + '"}}',
      ],
      signal,
    );
    return output;
  };
  const missing = missingImmichVolumes(library, await inspect(), initialized !== undefined);
  for (const name of missing) {
    await engine.run(["volume", "create", "--label", owner + "=" + library, name], signal);
  }
  if (missing.length) missingImmichVolumes(library, await inspect(), true);
  if (!initialized) await NodeFSP.writeFile(marker, library, { flag: "wx", mode: 0o600 });
}

// Photos added before search and faces were on have neither. Immich only queues new uploads by
// itself, so ask it for whatever is still missing. Finished photos are skipped.
const queueMissing = `const { Queue } = require("bullmq");
const add = async (name, job) => {
  const queue = new Queue(name, { connection: { host: "redis" }, prefix: "immich_bull" });
  await queue.add(job, { force: false }, { removeOnComplete: true, removeOnFail: true });
  await queue.close();
};
Promise.all([
  add("smartSearch", "SmartSearchQueueAll"),
  add("faceDetection", "AssetDetectFacesQueueAll"),
  add("ocr", "OcrQueueAll"),
]).then(() => process.exit(0), () => process.exit(1));`;

// Keep the server unpublished by streaming connections through the exact container.
const connect = `const socket = require("node:net").connect(2283, "127.0.0.1");
process.stdin.pipe(socket).pipe(process.stdout);
socket.on("close", () => process.stdin.destroy());
process.stdin.on("close", () => socket.destroy());`;

async function privateBridge(engine: Engine, container: string) {
  const folder = await NodeFSP.mkdtemp("/tmp/an-immich-");
  const socket = NodePath.join(folder, "app.sock");
  const clients = new Set<NodeNet.Socket>();
  const server = NodeNet.createServer((client) => {
    clients.add(client);
    const channel = engine.stream(["exec", "-i", container, "node", "-e", connect]);
    const close = () => client.destroy();
    channel.once("error", close);
    channel.stdin.once("error", close);
    channel.stdout.once("error", close);
    channel.once("close", close);
    client.once("error", close);
    client.once("close", () => {
      clients.delete(client);
      channel.stdin.end();
      if (channel.exitCode === null) channel.kill();
    });
    client.pipe(channel.stdin);
    channel.stdout.pipe(client);
  });
  try {
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(socket, resolve);
    });
  } catch (error) {
    await NodeFSP.rm(folder, { recursive: true, force: true });
    throw error;
  }
  return {
    socket,
    async close() {
      for (const client of clients) client.destroy();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      await NodeFSP.rm(folder, { recursive: true, force: true });
    },
  };
}

export async function startImmichRuntime(root: string, signal: AbortSignal) {
  signal.throwIfAborted();
  const runtime = await project(root, signal);
  const { engine, compose } = runtime;
  await prepareVolumes(runtime, signal);
  await pullImages(runtime, signal);
  await fetchModels(runtime, signal);
  const attached = await engine.run(
    [
      "ps",
      "-aq",
      ...volumes.flatMap((name) => ["--filter", "volume=" + runtime.library + "-" + name]),
    ],
    signal,
  );
  if (attached) throw new Error("The Immich library is already attached to another container.");
  let bridge: Awaited<ReturnType<typeof privateBridge>> | undefined;
  let closing: Promise<void> | undefined;
  let waiter: ReturnType<Engine["stream"]> | undefined;
  const stop = () =>
    (closing ??= (async () => {
      try {
        await bridge?.close();
      } finally {
        waiter?.kill();
        await compose(["down", "--timeout", "15"]);
      }
    })());
  try {
    await compose(
      [
        "up",
        "--detach",
        "--quiet-pull",
        "--wait",
        "--wait-timeout",
        "240",
        "--no-recreate",
        "--pull",
        "missing",
      ],
      signal,
    );
    const container = await compose(["ps", "--quiet", "server"], signal);
    if (!/^[a-f0-9]{64}$/.test(container)) throw new Error("Immich did not start.");
    // A failure here only delays indexing until the next launch.
    await engine
      .run(["exec", "-w", "/usr/src/app/server", container, "node", "-e", queueMissing], signal)
      .catch(() => signal.throwIfAborted());
    bridge = await privateBridge(engine, container);
    signal.throwIfAborted();
    const monitor = engine.stream(["wait", container]);
    waiter = monitor;
    waiter.stdin.end();
    waiter.stdout.resume();
    const exited = new Promise<void>((resolve) => {
      monitor.once("error", () => resolve());
      monitor.once("close", () => resolve());
    });
    return { socket: bridge.socket, stop, exited };
  } catch (error) {
    await stop();
    throw error;
  }
}
