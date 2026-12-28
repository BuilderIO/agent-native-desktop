// oxlint-disable effecttsgo/node-builtin-import -- The launcher owns a private, pinned release of each local web app and its profile. The profile is user data.
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";
import * as NodeHttp from "node:http";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeUtil from "node:util";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { bindAppGateway } from "./AppGateway.ts";
import { createLiveMods, trackedAssets } from "./localWeb/liveMods.ts";
import { startCodeReviews } from "./localWeb/codeServerReviews.ts";
import type { GetStage } from "./BackgroundGet.ts";
import { buildSlots } from "./buildSlots.ts";
import { createAppTab } from "./AppTab.ts";
import { LOCAL_WEB_TOKEN_HEADER, startLocalWebGateway } from "./LocalWebGateway.ts";
import type {
  LocalWebLaunchContext,
  LocalWebManifest,
  LocalWebMod,
  LocalWebStaticSite,
} from "./LocalWebManifest.ts";
import { spawnLocalWebProcess } from "./LocalWebProcess.ts";
import { installPythonPackages } from "./LocalWebPython.ts";
import { intelMac } from "./MacToolReleases.ts";
import { createT3BuildTools, unpackPinnedTool, verifyTool } from "./T3BuildTools.ts";

const exec = NodeUtil.promisify(NodeChildProcess.execFile);
// A Unix socket path must fit in sockaddr_un, 104 bytes on macOS, with room to spare.
const SOCKET_PATH_LIMIT = 90;
const MODS_FILE = "mods.json";

export async function directory(path: string) {
  await NodeFSP.mkdir(path, { recursive: true, mode: 0o700 });
  if (!(await NodeFSP.lstat(path)).isDirectory()) throw new Error("Invalid app directory.");
  return NodeFSP.realpath(path);
}

// Electron reports the macOS release in the main process; a runtime without it is not checked.
function checkMacOS(manifest: LocalWebManifest) {
  const version = (process as { getSystemVersion?: () => string }).getSystemVersion?.();
  if (manifest.minMacOS && version && Number.parseInt(version, 10) < manifest.minMacOS)
    throw new Error(`${manifest.name} needs macOS ${manifest.minMacOS} or later.`);
}

function localWebRelease(manifest: LocalWebManifest) {
  checkMacOS(manifest);
  const release = manifest.release[intelMac ? "x64" : "arm64"];
  if (!release) throw new Error(`${manifest.name} needs a Mac with Apple silicon.`);
  return release;
}

function inside(root: string, child: string) {
  const resolved = NodePath.resolve(root, child);
  if (resolved !== root && !resolved.startsWith(root + NodePath.sep))
    throw new Error("The release names a path outside its folder.");
  return resolved;
}

const STATIC_MIME: Readonly<Record<string, string>> = {
  ".css": "text/css; charset=utf-8",
  ".html": "text/html; charset=utf-8",
  ".ico": "image/x-icon",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".map": "application/json; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".png": "image/png",
  ".svg": "image/svg+xml",
  ".ttf": "font/ttf",
  ".txt": "text/plain; charset=utf-8",
  ".wasm": "application/wasm",
  ".webp": "image/webp",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
};

// Serves a verified static web bundle strictly inside `staticRoot` over the private Unix socket.
async function startStaticWebServer(staticRoot: string, socketPath: string) {
  const root = await NodeFSP.realpath(staticRoot);
  const server = NodeHttp.createServer((req, res) => {
    const method = req.method ?? "GET";
    if (method !== "GET" && method !== "HEAD") {
      res.writeHead(405, { "Content-Type": "text/plain; charset=utf-8" });
      res.end("method not allowed");
      return;
    }
    let pathname: string;
    try {
      pathname = decodeURIComponent(new URL(req.url ?? "/", "http://127.0.0.1").pathname);
    } catch {
      res.writeHead(400, { "Content-Type": "text/plain; charset=utf-8" });
      res.end("bad request");
      return;
    }
    if (pathname.endsWith("/")) pathname += "index.html";
    const candidates = [pathname.slice(1)];
    if (!NodePath.extname(pathname)) candidates.push(`${pathname.slice(1)}.html`);
    let resolved: string | undefined;
    for (const rel of candidates) {
      try {
        const candidate = inside(root, rel);
        if (NodeFS.statSync(candidate).isFile()) {
          resolved = candidate;
          break;
        }
      } catch {
        continue;
      }
    }
    if (!resolved) {
      res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
      res.end("not found");
      return;
    }
    const mime =
      STATIC_MIME[NodePath.extname(resolved).toLowerCase()] ?? "application/octet-stream";
    res.writeHead(200, {
      "Content-Type": mime,
      "X-Content-Type-Options": "nosniff",
    });
    if (method === "HEAD") {
      res.end();
      return;
    }
    const stream = NodeFS.createReadStream(resolved);
    stream.on("error", () => {
      if (!res.headersSent) res.writeHead(500);
      res.end();
    });
    stream.pipe(res);
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(socketPath, () => {
      server.off("error", reject);
      resolve();
    });
  });
  let exited = false;
  let resolveExit: (() => void) | undefined;
  const exitPromise = new Promise<void>((resolve) => {
    resolveExit = resolve;
  });
  server.once("close", () => {
    exited = true;
    resolveExit?.();
  });
  return {
    exited: exitPromise,
    hasExited: () => exited,
    stop: async () => {
      await new Promise<void>((resolve) => server.close(() => resolve()));
      return true;
    },
  };
}

async function buildStaticWebSite(
  root: string,
  stage: string,
  staticSite: LocalWebStaticSite,
  cancel: AbortSignal,
  limited: () => AbortSignal,
  report: (stage: GetStage) => void,
) {
  const build = staticSite.build;
  if (!build) return;
  const sourceDir = inside(stage, build.sourceRoot);
  const tools = createT3BuildTools(
    await directory(NodePath.join(root, ".build-tools")),
    process.env,
  );
  await tools.ensure(false, async () => true, cancel);
  const { program, env } = await tools.command("pnpm");
  const runEnv = {
    ...env,
    COREPACK_ENABLE_DOWNLOAD_PROMPT: "0",
    CI: "true",
    ...build.env,
  };
  await exec(program, ["install", "--frozen-lockfile", "--ignore-scripts"], {
    cwd: sourceDir,
    env: runEnv,
    signal: limited(),
    maxBuffer: 16 * 1024 * 1024,
  });
  await build.prepare?.(sourceDir);
  for (const filter of [...(build.prereqFilters ?? []), build.buildFilter]) {
    await buildSlots.run(
      () => {
        report("building");
        return exec(program, ["--filter", filter, "build"], {
          cwd: sourceDir,
          env: runEnv,
          signal: limited(),
          maxBuffer: 16 * 1024 * 1024,
        });
      },
      cancel,
      () => report("waiting"),
    );
  }
  const builtOut = inside(sourceDir, build.outputDir);
  const target = inside(stage, staticSite.root);
  await NodeFSP.mkdir(NodePath.dirname(target), { recursive: true, mode: 0o700 });
  await NodeFSP.rename(builtOut, target);
  await NodeFSP.rm(sourceDir, { recursive: true, force: true });
}

// A Python or source-built static app needs more time than unpacking one binary.
function installTimeout(manifest: LocalWebManifest) {
  return manifest.python || manifest.staticSite?.build ? 900_000 : 300_000;
}

export async function installLocalWebRuntime(
  manifest: LocalWebManifest,
  base: string,
  signal: AbortSignal,
  beforePublish?: () => void,
  report?: (stage: GetStage) => void,
) {
  const root = await directory(base);
  signal.throwIfAborted();
  await install(manifest, root, signal, beforePublish, report);
  return manifest.version;
}

async function install(
  manifest: LocalWebManifest,
  root: string,
  cancel: AbortSignal,
  beforePublish?: () => void,
  report: (stage: GetStage) => void = () => {},
  opening = false,
) {
  const limited = () => AbortSignal.any([cancel, AbortSignal.timeout(installTimeout(manifest))]);
  let signal = limited();
  const release = localWebRelease(manifest);
  const runtime = await directory(NodePath.join(root, "runtime"));
  const folder = NodePath.join(runtime, intelMac ? manifest.version + "-x64" : manifest.version);
  const tool = inside(folder, release.entry);
  const verifyEntry = async (path: string) => {
    if (manifest.staticSite?.build && !release.entrySha256) {
      if (!(await NodeFSP.lstat(path)).isFile()) throw new Error("Invalid static entry.");
      return;
    }
    await verifyTool(path, release.entrySha256, signal);
  };
  try {
    await verifyEntry(tool);
    return { tool, folder, version: manifest.version };
  } catch {
    // Open is independent of Get/Update. Never block an existing compatible
    // export on a network download, or report it as the new version.
    const previous = manifest.staticSite?.previous?.version;
    if (opening && previous) {
      const old = inside(runtime, intelMac ? previous + "-x64" : previous);
      const entry = inside(old, release.entry);
      try {
        if ((await NodeFSP.realpath(entry)) === entry) {
          await verifyEntry(entry);
          return { tool: entry, folder: old, version: previous };
        }
      } catch {
        // No usable prior export. A fresh install is required.
      }
    }
  }
  signal.throwIfAborted();
  const stage = await NodeFSP.mkdtemp(NodePath.join(runtime, ".setup-"));
  try {
    await unpackPinnedTool(
      stage,
      { title: manifest.name, url: release.url, bytes: release.bytes, hash: release.sha256 },
      [...release.extract],
      signal,
    );
    await NodeFSP.rm(NodePath.join(stage, "archive"), { force: true });
    if (manifest.staticSite?.build) {
      await buildStaticWebSite(root, stage, manifest.staticSite, cancel, limited, report);
      // Waiting for another build must not use up the time left for the remaining steps.
      signal = limited();
    }
    const extracted = inside(stage, release.entry);
    await verifyEntry(extracted);
    if (release.teamId) {
      await exec("/usr/bin/codesign", ["--verify", "--strict", extracted], { signal });
      const { stderr } = await exec("/usr/bin/codesign", ["-dv", extracted], { signal });
      if (!stderr.split("\n").includes(`TeamIdentifier=${release.teamId}`))
        throw new Error(`The ${manifest.name} signature did not match.`);
    }
    if (!manifest.staticSite) await NodeFSP.chmod(extracted, 0o700);
    if (manifest.python) await installPythonPackages(manifest.python, extracted, stage, signal);
    signal.throwIfAborted();
    beforePublish?.();
    await NodeFSP.rm(folder, { recursive: true, force: true });
    await NodeFSP.rename(stage, folder);
  } catch (error) {
    await NodeFSP.rm(stage, { recursive: true, force: true });
    throw error;
  }
  return { tool, folder, version: manifest.version };
}

// The profile replaces the user's home for this app. Nothing is read from or written to
// configuration the person already has.
export function localWebEnv(profile: string): Record<string, string> {
  const xdg = NodePath.join(profile, "xdg");
  return {
    HOME: NodePath.join(profile, "home"),
    XDG_DATA_HOME: NodePath.join(xdg, "data"),
    XDG_CONFIG_HOME: NodePath.join(xdg, "config"),
    XDG_STATE_HOME: NodePath.join(xdg, "state"),
    XDG_CACHE_HOME: NodePath.join(xdg, "cache"),
    TMPDIR: NodePath.join(profile, "tmp"),
    PATH: "/usr/bin:/bin:/usr/sbin:/sbin",
    SHELL: "/bin/zsh",
    LANG: "en_US.UTF-8",
  };
}

const SEED_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

// Writes each file only where nothing exists yet. Every folder on the way must be a real folder,
// and the file itself is created exclusively, so a link planted in the profile is never followed.
export async function seedProfileFiles(profile: string, files: Readonly<Record<string, string>>) {
  for (const [relative, content] of Object.entries(files)) {
    const parts = relative.split("/");
    if (!parts.every((part) => SEED_NAME.test(part) && part !== "." && part !== ".."))
      throw new Error("The app seeds a file outside its profile.");
    let folder = profile;
    for (const part of parts.slice(0, -1)) {
      folder = NodePath.join(folder, part);
      await NodeFSP.mkdir(folder, { mode: 0o700 }).catch((error: NodeJS.ErrnoException) => {
        if (error.code !== "EEXIST") throw error;
      });
      if (!(await NodeFSP.lstat(folder)).isDirectory())
        throw new Error("The app seeds a file outside its profile.");
    }
    await NodeFSP.writeFile(NodePath.join(folder, parts.at(-1)!), content, {
      flag: "wx",
      mode: 0o600,
    }).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== "EEXIST") throw error;
    });
  }
}

const STARTERS_MARKER = ".starters.json";

// Starter files are offered once. The profile keeps a marker of every path it has handled, so a
// file the person deleted is not put back, and one that was already there is never overwritten.
// Only a missing marker means a first run. A marker that cannot be read or is not a list of paths
// could hide a deletion, so nothing is seeded and the marker is left exactly as it is.
export async function seedStarterFiles(profile: string, files: Readonly<Record<string, string>>) {
  if (Object.keys(files).length === 0) return;
  const marker = NodePath.join(profile, STARTERS_MARKER);
  const handled = new Set<string>();
  try {
    const parsed: unknown = JSON.parse(await NodeFSP.readFile(marker, "utf8"));
    if (!Array.isArray(parsed) || !parsed.every((entry) => typeof entry === "string")) return;
    for (const entry of parsed) handled.add(entry);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") return;
  }
  const pending = Object.fromEntries(Object.entries(files).filter(([path]) => !handled.has(path)));
  if (Object.keys(pending).length === 0) return;
  await seedProfileFiles(profile, pending);
  const temp = `${marker}.${NodeCrypto.randomUUID()}.tmp`;
  await NodeFSP.writeFile(temp, JSON.stringify([...handled, ...Object.keys(pending)]), {
    mode: 0o600,
  });
  await NodeFSP.rename(temp, marker);
}

export async function privateSocketDirectory() {
  // A profile-relative TMPDIR (QA proof roots, deep user folders) can leave no room for a socket
  // name. The socket folder is private (0700) and short-lived, so a short system folder is safe.
  for (const base of [NodeOS.tmpdir(), "/tmp"]) {
    const folder = await NodeFSP.mkdtemp(NodePath.join(base, "anw-"));
    if (HostProcess.Platform.defaultValue() === "win32")
      return { folder, socket: "\\\\.\\pipe\\agent-native-" + NodeCrypto.randomUUID() };
    await NodeFSP.chmod(folder, 0o700);
    const socket = NodePath.join(folder, "s");
    if (Buffer.byteLength(socket) <= SOCKET_PATH_LIMIT) return { folder, socket };
    await NodeFSP.rm(folder, { recursive: true, force: true });
  }
  throw new Error("The temporary folder path is too long for a private socket.");
}

type UpstreamTarget = { readonly socket: string } | { readonly port: number };

function ping(
  target: UpstreamTarget,
  path: string,
  headers: Readonly<Record<string, string>> | undefined,
  signal: AbortSignal,
) {
  return new Promise<boolean>((resolve) => {
    const request = NodeHttp.request(
      {
        ...("socket" in target
          ? { socketPath: target.socket }
          : { hostname: "127.0.0.1", port: target.port }),
        path,
        method: "GET",
        ...(headers ? { headers } : {}),
        signal,
      },
      (response) => {
        response.resume();
        resolve(response.statusCode === 200);
      },
    );
    request.setTimeout(2000, () => request.destroy());
    request.on("error", () => resolve(false));
    request.end();
  });
}

// Loopback TCP listens on a shared host namespace, so the manifest must supply per-launch
// upstream authentication that varies with the random launch secret.
function loopbackAuthHeaders(
  manifest: LocalWebManifest,
  context: LocalWebLaunchContext,
): Readonly<Record<string, string>> {
  const resolve = (ctx: LocalWebLaunchContext) =>
    manifest.run.readyHeaders?.(ctx) ?? manifest.run.upstreamHeaders?.(ctx) ?? {};
  const entries = Object.entries(resolve(context)).filter(([, value]) => value.trim().length > 0);
  if (entries.length === 0) {
    throw new Error("Loopback local web apps must authenticate upstream requests.");
  }
  const probe = resolve({ ...context, secret: `${context.secret}-probe` });
  if (!entries.some(([key, value]) => probe[key] !== value)) {
    throw new Error("Loopback local web apps must use a per-launch upstream secret.");
  }
  return Object.fromEntries(entries);
}

const CUSTOM_LIMIT = 256 * 1024;

// Changes the person asked an assistant to make live in <app folder>/custom as mod.css and mod.js.
// They load like any other mod: off until turned on, removable without touching the app's own data.
async function customMod(root: string, stylesOnly: boolean): Promise<LocalWebMod | undefined> {
  async function read(name: string) {
    const file = NodePath.join(root, "custom", name);
    const info = await NodeFSP.lstat(file).catch(() => undefined);
    if (!info?.isFile() || info.size > CUSTOM_LIMIT) return undefined;
    return NodeFSP.readFile(file, "utf8");
  }
  const [style, script] = await Promise.all([
    read("mod.css"),
    stylesOnly ? undefined : read("mod.js"),
  ]);
  if (style === undefined && script === undefined) return undefined;
  return {
    id: "custom",
    name: "Your changes",
    description: "The changes you asked an assistant to make.",
    ...(style !== undefined ? { style } : {}),
    ...(script !== undefined ? { script } : {}),
  };
}

async function modsFor(root: string, manifest: LocalWebManifest) {
  const custom = await customMod(root, manifest.stylesOnly === true);
  return [...(manifest.mods ?? []), ...(custom ? [custom] : [])];
}

async function readEnabled(root: string, mods: readonly LocalWebMod[]) {
  try {
    const parsed: unknown = JSON.parse(
      await NodeFSP.readFile(NodePath.join(root, MODS_FILE), "utf8"),
    );
    const enabled = Array.isArray(parsed) ? parsed : [];
    return new Set(mods.filter((mod) => enabled.includes(mod.id)).map((mod) => mod.id));
  } catch {
    return new Set<string>();
  }
}

export async function stopLocalWebRuntime(options: {
  readonly name: string;
  readonly closeGateway?: () => Promise<void>;
  readonly stopProcess: () => Promise<boolean>;
  readonly removeSockets: () => Promise<void>;
}): Promise<void> {
  let gatewayError: unknown;
  try {
    await options.closeGateway?.();
  } catch (error) {
    gatewayError = error;
  }
  const stopped = await options.stopProcess();
  if (!stopped) {
    throw gatewayError !== undefined
      ? new Error(`Could not stop ${options.name} cleanly.`, { cause: gatewayError })
      : new Error(`Could not stop ${options.name} cleanly.`);
  }
  await options.removeSockets();
  if (gatewayError !== undefined) throw gatewayError;
}

export interface LocalWebAppOptions {
  readonly project?: () => Promise<string | undefined>;
}

export function createLocalWebApp(
  base: string,
  manifest: LocalWebManifest,
  options?: LocalWebAppOptions,
) {
  const tab = createAppTab({
    id: manifest.id,
    name: manifest.name,
    ...(manifest.assistant ? { actions: manifest.assistant.actions } : {}),
    start: async (signal, forward) => {
      const root = await directory(base);
      const {
        tool,
        folder: runtime,
        version,
      } = await install(manifest, root, signal, undefined, undefined, true);
      const profile = await directory(NodePath.join(root, "profile"));
      const env = localWebEnv(profile);
      await Promise.all(
        [
          ...Object.values(env).filter((value) => value.startsWith(profile)),
          ...(manifest.run.folders ?? []).map((folder) => inside(profile, folder)),
        ].map(directory),
      );
      // Startup hooks and guest permissions belong to this exact launch.
      const catalog = await modsFor(root, manifest);
      const enabled = await readEnabled(root, catalog);
      const active = catalog.filter((mod) => enabled.has(mod.id));
      const assets = trackedAssets(active);
      const downloadFilenames = [
        ...(manifest.guest?.downloadFilenames ?? []),
        ...active.flatMap((mod) => (mod.downloadFilename ? [mod.downloadFilename] : [])),
      ];
      for (const mod of catalog) await mod.prepare?.(profile, enabled.has(mod.id));
      const project = await options?.project?.();
      const loopback = manifest.run.transport === "loopback";
      const attempts = loopback ? 3 : 1;
      for (let attempt = 0; attempt < attempts; attempt++) {
        signal.throwIfAborted();
        const sockets = loopback ? undefined : await privateSocketDirectory();
        const port = loopback ? NodeCrypto.randomInt(49152, 65500) : undefined;
        const context: LocalWebLaunchContext = {
          socket: sockets?.socket ?? "",
          ...(port !== undefined ? { port } : {}),
          profile,
          runtime,
          secret: NodeCrypto.randomBytes(32).toString("base64url"),
          ...(project ? { project } : {}),
        };
        const readyHeaders = loopback
          ? loopbackAuthHeaders(manifest, context)
          : manifest.run.readyHeaders?.(context);
        try {
          await seedProfileFiles(profile, manifest.run.files?.(context) ?? {});
          await seedStarterFiles(profile, manifest.run.starters?.(context) ?? {});
        } catch (error) {
          if (sockets) await NodeFSP.rm(sockets.folder, { recursive: true, force: true });
          throw error;
        }
        // The app never prints through us: its output could carry the launch secret.
        const reviewSocket =
          manifest.id === "code-server" && enabled.has("route-comments") && sockets
            ? NodePath.join(sockets.folder, "r")
            : undefined;
        let reviews: Awaited<ReturnType<typeof startCodeReviews>> | undefined;
        const serverProcess = manifest.staticSite
          ? await startStaticWebServer(inside(runtime, manifest.staticSite.root), sockets!.socket)
          : spawnLocalWebProcess(tool, [...manifest.run.args(context)], {
              cwd: profile,
              env: {
                ...env,
                ...manifest.run.env?.(context),
                ...(reviewSocket ? { AGENT_NATIVE_REVIEW_SOCKET: reviewSocket } : {}),
              },
            });
        let gatewayClose: (() => Promise<void>) | undefined;
        let upgrade: Promise<string | undefined> | undefined;
        const cancelUpgrade = new AbortController();
        async function stop() {
          cancelUpgrade.abort();
          reviews?.close();
          const closeGateway = gatewayClose;
          gatewayClose = undefined;
          await stopLocalWebRuntime({
            name: manifest.name,
            ...(closeGateway ? { closeGateway } : {}),
            stopProcess: serverProcess.stop,
            removeSockets: async () => {
              if (sockets) await NodeFSP.rm(sockets.folder, { recursive: true, force: true });
            },
          });
          await upgrade;
        }
        try {
          if (reviewSocket) reviews = await startCodeReviews(reviewSocket, forward);
          const target: UpstreamTarget = loopback ? { port: port! } : { socket: sockets!.socket };
          const ready = AbortSignal.any([signal, AbortSignal.timeout(60_000)]);
          for (;;) {
            ready.throwIfAborted();
            if (serverProcess.hasExited()) throw new Error("exited");
            if (await ping(target, manifest.run.ready, readyHeaders, ready)) break;
            // oxlint-disable-next-line effecttsgo/global-timers -- Poll the starting child until it answers.
            await new Promise((resolve) => setTimeout(resolve, 150));
          }
          const token = NodeCrypto.randomBytes(32).toString("base64url");
          const storage = await directory(NodePath.join(root, "web"));
          const gateway = await bindAppGateway(root, (gwPort) =>
            startLocalWebGateway({
              ...(loopback ? { upstreamPort: port! } : { socket: sockets!.socket }),
              token,
              port: gwPort,
              upstreamHeaders: manifest.run.upstreamHeaders?.(context) ?? {},
              websockets: manifest.run.websockets === true,
              hiddenCookies: manifest.run.hiddenCookies ?? [],
              ...(manifest.id === "code-server" && enabled.has("modern-workbench")
                ? { onCodeEvent: forward }
                : {}),
              mods: () => [
                ...(manifest.pageFix
                  ? [
                      {
                        id: "app-fix",
                        name: "",
                        description: "",
                        script: manifest.pageFix,
                        ...(manifest.pageFixEarly ? { early: true } : {}),
                      },
                    ]
                  : []),
                ...assets,
              ],
            }),
          );
          gatewayClose = gateway.close;
          signal.throwIfAborted();
          // Serve the working copy for this entire session. Build beside it and
          // retry on the next launch if the network or build was unavailable.
          const previous = manifest.staticSite?.previous;
          const legacy = previous?.version === version;
          const allowedReadOrigins = legacy
            ? previous.allowedReadOrigins
            : manifest.guest?.allowedReadOrigins;
          if (legacy) {
            upgrade = installLocalWebRuntime(
              manifest,
              root,
              AbortSignal.any([signal, cancelUpgrade.signal]),
            ).catch(() => undefined);
          }
          return {
            ...(reviews ? { reviewReply: reviews.reply } : {}),
            origin: gateway.origin,
            url: gateway.url.slice(0, -1) + (manifest.run.startPath?.(context) ?? "/"),
            version,
            exited: serverProcess.exited,
            health: async () =>
              !serverProcess.hasExited() &&
              (await ping(target, manifest.run.ready, readyHeaders, AbortSignal.timeout(3000)))
                ? "up"
                : "down",
            onLoaded: store.live.open(signal, gateway.origin, active),
            guest: {
              storage,
              headers: { [LOCAL_WEB_TOKEN_HEADER]: token },
              blobUrls: manifest.guest?.blobUrls === true || downloadFilenames.length > 0,
              ...(downloadFilenames.length ? { downloadFilenames } : {}),
              ...(manifest.guest?.allowBlobExport
                ? { allowBlobExport: manifest.guest.allowBlobExport }
                : {}),
              ...(manifest.guest?.imageDataExtensions?.length
                ? { imageDataExtensions: manifest.guest.imageDataExtensions }
                : {}),
              ...(manifest.guest?.serverDownload
                ? { serverDownload: manifest.guest.serverDownload }
                : {}),
              ...(manifest.guest?.saveExtensions?.length
                ? {
                    savePicker: { extension: manifest.guest.defaultSaveExtension },
                    exportExtensions: manifest.guest.saveExtensions,
                  }
                : {}),
              ...(allowedReadOrigins?.length ? { allowedReadOrigins } : {}),
            },
            stop,
          };
        } catch (error) {
          await stop();
          if (
            attempt === attempts - 1 ||
            signal.aborted ||
            !(error instanceof Error && error.message === "exited")
          )
            throw error;
        }
      }
      throw new Error(`Could not start ${manifest.name}.`);
    },
    async remove() {
      await NodeFSP.rm(NodePath.join(base, "runtime"), { recursive: true, force: true });
      await NodeFSP.rm(NodePath.join(base, "custom"), { recursive: true, force: true });
      await NodeFSP.rm(NodePath.join(base, MODS_FILE), { force: true });
    },
  });

  const store = createLocalWebModStore(base, (root) => modsFor(root, manifest));
  return { tab, mods: store.mods, setMod: store.setMod };
}

// The saved choice of mods lives in one file beside an app's folders. Reading it never fails: a
// missing or damaged file means every mod is off.
export function createLocalWebModStore(
  base: string,
  catalogOf: (root: string) => Promise<readonly LocalWebMod[]>,
) {
  const live = createLiveMods();
  let writes = Promise.resolve();
  return {
    live,
    async mods() {
      const root = await directory(base);
      const catalog = await catalogOf(root);
      const enabled = await readEnabled(root, catalog);
      return catalog.map((mod) => ({
        id: mod.id,
        name: mod.name,
        description: mod.description,
        enabled: enabled.has(mod.id),
        ...live.state(mod, enabled.has(mod.id)),
      }));
    },
    setMod(id: string, enabled: boolean) {
      // Different windows may submit siblings concurrently. Serialize the read/modify/write
      // and its live acknowledgement so neither selection can discard the other.
      const result = writes.then(async () => {
        const root = await directory(base);
        const catalog = await catalogOf(root);
        if (!catalog.some((mod) => mod.id === id)) throw new Error("Unknown mod.");
        const next = await readEnabled(root, catalog);
        if (enabled) next.add(id);
        else next.delete(id);
        const file = NodePath.join(root, MODS_FILE);
        const temp = `${file}.${NodeCrypto.randomUUID()}.tmp`;
        await NodeFSP.writeFile(temp, JSON.stringify([...next]), { mode: 0o600 });
        await NodeFSP.rename(temp, file);
        await live.refresh();
      });
      writes = result.catch(() => {});
      return result;
    },
    async enabled(): Promise<readonly LocalWebMod[]> {
      const root = await directory(base);
      const catalog = await catalogOf(root);
      const on = await readEnabled(root, catalog);
      return catalog.filter((mod) => on.has(mod.id));
    },
  };
}
