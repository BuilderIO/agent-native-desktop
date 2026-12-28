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
const databaseImage =
  "ghcr.io/immich-app/postgres:14-vectorchord0.4.3-pgvectors0.2.0@sha256:bcf63357191b76a916ae5eb93464d65c07511da41e3bf7a8416db519b40b1c23";
const queueImage =
  "docker.io/valkey/valkey:9@sha256:418652cfb58ef879d4978c33553735d7147016032d5aefaa14c828e611eb9dfd";
// Rough room each one takes once unpacked, in bytes.
const images = { [image]: 3e9, [mlImage]: 1.5e9, [databaseImage]: 8e8, [queueImage]: 2e8 };
const modelBytes = 2.5e9;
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
// The loader can answer its health check with nothing downloaded, so look for the files.
const modelsPresent = `for model in clip/ViT-B-32__openai/v2/textual clip/ViT-B-32__openai/v2/visual \\
  facial-recognition/buffalo_l/v2/detection facial-recognition/buffalo_l/v2/recognition \\
  ocr/PP-OCRv5_mobile/v2/detection ocr/PP-OCRv5_mobile/v2/recognition; do
  test -s "/cache/$model/model.safetensors" || exit 1
done`;
const mlHealthcheck = (retries: number) => ({
  test: ["CMD", "python3", "healthcheck.py"],
  interval: "5s",
  retries,
});

// Each launch gets fresh containers and a private network. Only the explicitly owned
// volumes survive. The database secret is created and read entirely inside that network.
// Only the one-off model download can reach the internet, and it never sees the library.
// Without search, an older library still opens when the models cannot be downloaded.
export function immichCompose(library: string, search = true) {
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
          ...(search ? {} : { machineLearning: { enabled: false } }),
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
        image: databaseImage,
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
        image: queueImage,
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
      ...(search
        ? {
            "immich-machine-learning": {
              image: mlImage,
              logging: { driver: "none" },
              restart: "on-failure:5",
              environment: mlEnvironment,
              volumes: ["models:/cache"],
              healthcheck: mlHealthcheck(60),
            },
          }
        : {}),
      server: {
        image,
        logging: { driver: "none" },
        depends_on: {
          database: healthy,
          redis: healthy,
          ...(search ? { "immich-machine-learning": healthy } : {}),
        },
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

async function readLibraryId(root: string) {
  const id = await NodeFSP.readFile(NodePath.join(root, "library-id"), "utf8").catch(
    (error: NodeJS.ErrnoException) => {
      if (error.code !== "ENOENT") throw error;
      return "";
    },
  );
  return /^an-immich-[a-f0-9]{32}$/.test(id) ? id : undefined;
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
// The Store recognises these sentences and shows them translated, so keep them in step.
export const downloadFailed =
  "Immich could not finish downloading. Check your internet connection and try again.";
const volumesUnverified =
  "Immich could not verify the library volumes. Check your local Docker engine.";
const spaceRequired = "Not enough free space for Immich. Free up disk space and try again.";
export const memoryRequired = "Immich needs a computer with at least 6 GB of memory.";

function dockerFailure(output: string) {
  if (/no space left on device|disk quota exceeded/i.test(output)) return spaceRequired;
  if (/cannot allocate memory|exited \(137\)/i.test(output)) return memoryRequired;
  return dockerRequired;
}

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
          // A CLI waiting on a stuck daemon ignores SIGTERM. Compose gets the gentle stop, so
          // that it takes its own plugin down with it.
          killSignal: args[0] === "compose" ? "SIGTERM" : "SIGKILL",
          maxBuffer: 1024 * 1024,
          encoding: "utf8",
        },
        (error, stdout, stderr) => {
          if (error) reject(signal?.reason ?? new Error(dockerFailure(stderr)));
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

// The runs this process is using now. Any other run holding the library is left over from a
// crash or forced quit, which skipped its `down`. Only one Desktop uses a profile at a time.
const running = new Set<string>();

async function project(base: string, signal: AbortSignal) {
  const root = await immichDirectory(base);
  const library = await libraryId(root);
  const config = JSON.stringify(immichCompose(library));
  // Uninstall removes this folder, so without it this is a Get, until one finishes.
  if (!(await installed(root))) {
    await NodeFSP.writeFile(NodePath.join(root, getPending), "", { mode: 0o600 });
  }
  const engine = await localImmichDocker(root);
  const version = await engine.run(["compose", "version", "--short"], signal);
  if (!parseSemver(version) || compareSemverVersions(version, "2.23.1") < 0) {
    throw new Error(dockerRequired);
  }
  await engine.run(["version", "--format", "{{.Server.Version}}"], signal);
  const composer =
    (project: string, file: string) => (args: string[], signal?: AbortSignal, timeout?: number) =>
      engine.run(
        ["compose", "--project-name", project, "--file", "-", ...args],
        signal,
        file,
        timeout,
      );
  await removeLeftovers(library, engine, (stale) => composer(stale, config), signal);
  const name = "an-immich-run-" + NodeCrypto.randomUUID();
  running.add(name);
  return {
    root,
    library,
    engine,
    compose: composer(name, config),
    composeWithoutSearch: composer(name, JSON.stringify(immichCompose(library, false))),
    release: () => running.delete(name),
  };
}

// The sweep at Desktop start and one from an Open must not take the same run down together.
let sweeping: Promise<unknown> = Promise.resolve();

function removeLeftovers(...args: Parameters<typeof sweepLeftovers>) {
  const signal = args[3];
  const sweep = sweeping.then(() => sweepLeftovers(...args));
  sweeping = sweep.catch(() => {});
  // A caller with its own limit does not wait out the sweep ahead of it.
  const stopped = new Promise<never>((_, reject) => {
    if (signal.aborted) reject(signal.reason);
    else signal.addEventListener("abort", () => reject(signal.reason), { once: true });
  });
  return Promise.race([sweep, stopped]);
}

async function sweepLeftovers(
  library: string,
  engine: Engine,
  compose: (project: string) => (args: string[], signal?: AbortSignal) => Promise<string>,
  signal: AbortSignal,
) {
  const holders = await engine.run(
    [
      "ps",
      "-a",
      ...[...volumes, modelVolume].flatMap((name) => [
        "--filter",
        "volume=" + library + "-" + name,
      ]),
      "--format",
      '{{.Label "com.docker.compose.project"}}',
    ],
    signal,
  );
  for (const name of new Set(holders.split("\n"))) {
    if (!name.startsWith("an-immich-run-") || running.has(name)) continue;
    // If it stays, the attached check before a launch still refuses to start beside it.
    await compose(name)(["--profile", "models", "down", "--timeout", "15"], signal).catch(() =>
      signal.throwIfAborted(),
    );
  }
}

/** Removes containers an earlier crash left behind, so none stays running until the next Open. */
export async function cleanUpImmich(base: string, signal = AbortSignal.timeout(120_000)) {
  if (!immichSupportedOnHost()) return;
  const library = await readLibraryId(base);
  if (!library || !(await installed(base))) return;
  const root = await immichDirectory(base);
  const engine = await localImmichDocker(root);
  const config = JSON.stringify(immichCompose(library));
  await removeLeftovers(
    library,
    engine,
    (name) => (args, signal) =>
      engine.run(["compose", "--project-name", name, "--file", "-", ...args], signal, config),
    signal,
  );
}

/** Frees what Get downloaded. The library volumes stay. */
export async function removeImmichDownloads(base: string) {
  if (!immichSupportedOnHost()) return;
  const library = await readLibraryId(base);
  if (!library || !(await installed(base))) return;
  // Uninstall finishes even if Docker stops answering.
  const signal = AbortSignal.timeout(60_000);
  await cleanUpImmich(base, signal);
  const engine = await localImmichDocker(await immichDirectory(base));
  await NodeFSP.rm(NodePath.join(base, "models-ready"), { force: true });
  await engine.run(["volume", "rm", library + "-" + modelVolume], signal).catch(() => {});
  // Another Immich library on this Docker needs the same images.
  const libraries = await engine.run(
    ["volume", "ls", "--filter", "label=" + owner, "--format", '{{.Label "' + owner + '"}}'],
    signal,
  );
  if (libraries.split("\n").some((other) => other && other !== library)) return;
  // Only Immich's own images, and only those this library downloaded. Docker keeps one that
  // any container, running or stopped, still uses.
  for (const ref of await downloadedImages(base)) {
    await engine.run(["image", "rm", ref], signal).catch(() => {});
  }
  await NodeFSP.rm(NodePath.join(base, downloaded), { force: true });
}

const getPending = "get-pending";
const downloaded = "downloaded-images";
const installed = (base: string) =>
  NodeFSP.stat(NodePath.join(base, "runtime")).then(
    () => true,
    () => false,
  );

async function downloadedImages(base: string) {
  const list = await NodeFSP.readFile(NodePath.join(base, downloaded), "utf8").catch(
    (error: NodeJS.ErrnoException) => {
      if (error.code !== "ENOENT") throw error;
      return "";
    },
  );
  return [image, mlImage].filter((ref) => list.split("\n").includes(ref));
}

// Notes which of Immich's own images are about to arrive, so Uninstall removes no others.
async function noteDownloads(
  { root, engine }: Awaited<ReturnType<typeof project>>,
  signal: AbortSignal,
) {
  const noted = new Set<string>(await downloadedImages(root));
  for (const ref of [image, mlImage]) {
    await engine.run(["image", "inspect", "--format", "{{.Id}}", ref], signal).catch(() => {
      signal.throwIfAborted();
      noted.add(ref);
    });
  }
  await NodeFSP.writeFile(NodePath.join(root, downloaded), [...noted].join("\n"), {
    mode: 0o600,
  });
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
      // Trying again cannot fix a full disk or too little memory.
      const message = error instanceof Error ? error.message : "";
      if (attempt === 5 || message === spaceRequired || message === memoryRequired) throw error;
      await NodeTimersPromises.setTimeout(attempt * wait, undefined, { signal });
    }
  }
}

// Nothing is contacted when every image is already on this computer.
const pullImages = ({ compose }: Awaited<ReturnType<typeof project>>, signal: AbortSignal) =>
  retryDownload(
    () => compose(["pull", "--quiet", "--policy", "missing"], signal, downloadLimit),
    signal,
  );

// One limit for everything Immich downloads, so a Get or an Open always ends.
const downloadLimit = 45 * 60_000;

async function freeBytes(engine: Engine, signal: AbortSignal) {
  // Docker inside a virtual machine keeps this folder where the host cannot measure it.
  return engine
    .run(["info", "--format", "{{.DockerRootDir}}"], signal, undefined, 30_000)
    .then((folder) => NodeFSP.statfs(folder))
    .then(
      ({ bavail, bsize }) => bavail * bsize,
      () => Infinity,
    );
}

// The room the next download needs. Nothing left to fetch is 0.
async function missingBytes(
  { root, library, engine }: Awaited<ReturnType<typeof project>>,
  signal: AbortSignal,
) {
  const missing = await Promise.all(
    Object.entries(images).map(([ref, bytes]) =>
      engine.run(["image", "inspect", "--format", "{{.Id}}", ref], signal).then(
        () => 0,
        () => bytes,
      ),
    ),
  );
  const ready = await NodeFSP.readFile(NodePath.join(root, "models-ready"), "utf8").catch(
    () => undefined,
  );
  const volume = await engine.run(
    ["volume", "ls", "-q", "--filter", "name=^" + library + "-" + modelVolume + "$"],
    signal,
  );
  const models = ready === IMMICH_VERSION && volume ? 0 : modelBytes;
  signal.throwIfAborted();
  return missing.reduce((total, bytes) => total + bytes, models);
}

async function checkRoom(runtime: Awaited<ReturnType<typeof project>>, signal: AbortSignal) {
  const needed = await missingBytes(runtime, signal);
  if (!needed) return;
  const memory = Number(await runtime.engine.run(["info", "--format", "{{.MemTotal}}"], signal));
  // A 6 GB computer reports a little under that.
  if (memory > 0 && memory < 5e9) throw new Error(memoryRequired);
  if ((await freeBytes(runtime.engine, signal)) < needed) throw new Error(spaceRequired);
}

async function download(runtime: Awaited<ReturnType<typeof project>>, signal: AbortSignal) {
  const limit = AbortSignal.any([signal, AbortSignal.timeout(downloadLimit)]);
  try {
    await checkRoom(runtime, limit);
    await noteDownloads(runtime, limit);
    await pullImages(runtime, limit);
    await fetchModels(runtime, limit);
  } catch (error) {
    signal.throwIfAborted();
    const message = error instanceof Error ? error.message : "";
    if ([spaceRequired, memoryRequired, volumesUnverified].includes(message)) throw error;
    if ((await freeBytes(runtime.engine, signal)) < 5e8) {
      throw new Error(spaceRequired, { cause: error });
    }
    throw new Error(downloadFailed, { cause: error });
  }
}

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
  if (before && before !== volume + ":" + library) throw new Error(volumesUnverified);
  const marker = NodePath.join(root, "models-ready");
  const ready = await NodeFSP.readFile(marker, "utf8").catch((error: NodeJS.ErrnoException) => {
    if (error.code !== "ENOENT") throw error;
    return undefined;
  });
  if (before && ready === IMMICH_VERSION) return;
  if (!before) {
    await engine.run(["volume", "create", "--label", owner + "=" + library, volume], signal);
  }
  await retryDownload(async () => {
    try {
      await compose(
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
        downloadLimit,
      );
      await compose(
        ["--profile", "models", "exec", "-T", "models", "sh", "-c", modelsPresent],
        signal,
        60_000,
      );
    } finally {
      // A stuck or unhealthy container is never reused by the next attempt.
      await compose(["--profile", "models", "down", "--timeout", "5"], undefined, 60_000).catch(
        () => {},
      );
    }
  }, signal);
  await NodeFSP.writeFile(marker, IMMICH_VERSION, { mode: 0o600 });
}

export async function installImmich(base: string, signal: AbortSignal, beforePublish?: () => void) {
  signal.throwIfAborted();
  const runtime = await project(base, signal);
  try {
    await download(runtime, signal);
  } finally {
    runtime.release();
  }
  signal.throwIfAborted();
  beforePublish?.();
  await NodeFSP.rm(NodePath.join(runtime.root, getPending), { force: true });
  return IMMICH_VERSION;
}

// An older library has its photos but not the search downloads. It opens at once without them,
// and they download while it is open, for the next Open.
async function addSearch(base: string, signal: AbortSignal) {
  // Its own project, so taking the download down never touches the running app.
  const runtime = await project(base, signal);
  try {
    await download(runtime, signal);
  } finally {
    runtime.release();
  }
}

// Whether this library has ever run: a failed Get leaves its database empty.
async function opened(
  { root, library, engine }: Awaited<ReturnType<typeof project>>,
  signal: AbortSignal,
) {
  if (await NodeFSP.stat(NodePath.join(root, getPending)).catch(() => undefined)) return false;
  return engine
    .run(
      [
        "run",
        "--rm",
        "--pull",
        "never",
        "--network",
        "none",
        "--volume",
        library + "-database:/database:ro",
        "--entrypoint",
        "test",
        databaseImage,
        "-f",
        "/database/PG_VERSION",
      ],
      signal,
      undefined,
      60_000,
    )
    .then(
      () => true,
      () => {
        signal.throwIfAborted();
        return false;
      },
    );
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
  try {
    return await launch(runtime, signal);
  } catch (error) {
    runtime.release();
    throw error;
  }
}

async function launch(runtime: Awaited<ReturnType<typeof project>>, signal: AbortSignal) {
  const { engine } = runtime;
  await prepareVolumes(runtime, signal);
  const existing = await opened(runtime, signal);
  const search = !existing || (await missingBytes(runtime, signal)) === 0;
  if (!existing) await download(runtime, signal);
  const compose = search ? runtime.compose : runtime.composeWithoutSearch;
  const attached = await engine.run(
    [
      "ps",
      "-aq",
      ...volumes.flatMap((name) => ["--filter", "volume=" + runtime.library + "-" + name]),
    ],
    signal,
  );
  if (attached) throw new Error("The Immich library is already attached to another container.");
  const downloads = new AbortController();
  let added: Promise<void> | undefined;
  let bridge: Awaited<ReturnType<typeof privateBridge>> | undefined;
  let closing: Promise<void> | undefined;
  let waiter: ReturnType<Engine["stream"]> | undefined;
  const stop = () =>
    (closing ??= (async () => {
      downloads.abort();
      try {
        await bridge?.close();
      } finally {
        waiter?.kill();
        try {
          await compose(["down", "--timeout", "15"], undefined, 60_000);
        } finally {
          runtime.release();
          await added;
        }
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
    if (search) {
      await engine
        .run(
          ["exec", "-w", "/usr/src/app/server", container, "node", "-e", queueMissing],
          signal,
          undefined,
          60_000,
        )
        .catch(() => signal.throwIfAborted());
    }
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
    await NodeFSP.rm(NodePath.join(runtime.root, getPending), { force: true });
    // Offline or cancelled, the library stays as it is and the next Open tries again.
    if (!search) added = addSearch(runtime.root, downloads.signal).catch(() => {});
    return { socket: bridge.socket, stop, exited };
  } catch (error) {
    await stop();
    throw error;
  }
}
