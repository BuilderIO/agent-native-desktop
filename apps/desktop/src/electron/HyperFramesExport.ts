// oxlint-disable effecttsgo/node-builtin-import -- Desktop installs verified Mac tools inside Studio's read-only runtime.
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import * as NodeUtil from "node:util";
import { previewBrowserRelease } from "@t3tools/shared/previewBrowserRelease";
import { intelMac } from "./MacToolReleases.ts";
import { unpackPinnedTool } from "./T3BuildTools.ts";

const browser = previewBrowserRelease("darwin", intelMac ? "x64" : "arm64")!;
const shell = "chrome-headless-shell-" + browser.platform;
const ffmpegVersion = "8.1.3-2";
const media = {
  title: "FFmpeg",
  url: `https://github.com/jellyfin/jellyfin-ffmpeg/releases/download/v${ffmpegVersion}/jellyfin-ffmpeg_${ffmpegVersion}_portable_mac${intelMac ? "64" : "arm64"}-gpl.tar.xz`,
  ...(intelMac
    ? {
        bytes: 38_099_916,
        hash: "d394180f1155f84857544a48a99869f5741ccc50c5a1f73d2797429a2b326448",
      }
    : {
        bytes: 32_904_768,
        hash: "d898cc819e7c4e9219d6410ddbdaada0838f14bec6ff89e283639915394cb43f",
      }),
};

// Studio 0.10.42 holds acquireRenderLock across executeRenderJob. Use one port
// and the exact address serve() binds, even if another process owns ::1.
const producer = "node_modules/hyperframes/dist/chunk-F76CP67F.js";
const signature = "function createFileServer(options) {";
const patched =
  signature + "\n  options = { ...options, port: Number(process.env.STUDIO_RENDER_PORT) };";

const localUrl = "url: `http://localhost:${boundPort}`";
const renderUrl = "url: `http://127.0.0.1:${boundPort}`";

function toolsDirectory(runtime: string) {
  return NodePath.join(runtime, `export-${browser.version}-${ffmpegVersion}`);
}

function toolPaths(destination: string) {
  return {
    HYPERFRAMES_BROWSER_PATH: NodePath.join(destination, shell, "chrome-headless-shell"),
    HYPERFRAMES_FFMPEG_PATH: NodePath.join(destination, "ffmpeg"),
    HYPERFRAMES_FFPROBE_PATH: NodePath.join(destination, "ffprobe"),
  };
}

export function exportEnvironment(runtime: string) {
  return {
    ...toolPaths(toolsDirectory(runtime)),
    // HyperFrames' macOS Seatbelt mode uses a single process and a DevTools pipe.
    CODEX_SANDBOX: "seatbelt",
  };
}

export async function prepareRenderServer(runtime: string, signal: AbortSignal) {
  const file = NodePath.join(runtime, producer);
  const source = await NodeFSP.readFile(file, "utf8");
  if (source.includes(patched) && source.includes(renderUrl)) return;
  if (!source.includes(signature) || !source.includes(localUrl))
    throw new Error("Unexpected Studio render server.");
  const pinned = source.includes(patched) ? source : source.replace(signature, patched);
  await using stage = await NodeFSP.mkdtempDisposable(NodePath.join(runtime, ".producer-"));
  const temp = NodePath.join(stage.path, "producer.js");
  await NodeFSP.writeFile(temp, pinned.replace(localUrl, renderUrl), { signal });
  await NodeFSP.rename(temp, file);
}

function toolsReady(directory: string) {
  return checkTools(directory).then(
    () => true,
    () => false,
  );
}

async function checkTools(directory: string) {
  if (!(await NodeFSP.lstat(directory)).isDirectory())
    throw new Error("Invalid Studio tools directory.");
  for (const path of Object.values(toolPaths(directory))) {
    const stat = await NodeFSP.lstat(path);
    if (!stat.isFile() || !stat.size) throw new Error("Invalid Studio export tool.");
    await NodeFSP.access(path, NodeFSP.constants.X_OK);
  }
}

// Keep tools leased between renders, including while another Desktop version is open.
export async function retainExportTools(runtime: string) {
  const lease = NodePath.join(toolsDirectory(runtime), ".studio-" + process.pid);
  await NodeFSP.writeFile(lease, "");
  return () => NodeFSP.unlink(lease).catch(() => {});
}

async function pruneTools(runtime: string) {
  for (const entry of await NodeFSP.readdir(runtime, { withFileTypes: true })) {
    if (!entry.isDirectory() || !/^export-\d+\.\d+\.\d+\.\d+-\d+\.\d+\.\d+-\d+$/.test(entry.name))
      continue;
    const path = NodePath.join(runtime, entry.name);
    if (path === toolsDirectory(runtime)) continue;
    const busy = (await NodeFSP.readdir(path)).some((name) => {
      const pid = /^\.studio-(\d+)$/.exec(name)?.[1];
      if (!pid) return false;
      try {
        process.kill(Number(pid), 0);
        return true;
      } catch (error) {
        return (error as NodeJS.ErrnoException).code !== "ESRCH";
      }
    });
    if (!busy) await NodeFSP.rm(path, { recursive: true, force: true });
  }
}

const installs = new Map<string, Promise<void>>();

export async function installExportTools(runtime: string, signal: AbortSignal) {
  signal.throwIfAborted();
  const active = installs.get(runtime);
  if (active) {
    await Promise.race([active, NodeUtil.aborted(signal, active)]);
    signal.throwIfAborted();
    return;
  }
  const pending = downloadTools(runtime, signal)
    .then(() => pruneTools(runtime).catch(() => {}))
    .finally(() => installs.delete(runtime));
  installs.set(runtime, pending);
  await pending;
}

async function downloadTools(runtime: string, signal: AbortSignal) {
  signal.throwIfAborted();
  const destination = toolsDirectory(runtime);
  if (await toolsReady(destination)) return;
  const { bavail, bsize } = await NodeFSP.statfs(runtime);
  if (bavail * bsize < 600_000_000) throw new Error("Free 600 MB to install Studio export tools.");
  await using work = await NodeFSP.mkdtempDisposable(NodePath.join(runtime, ".export-"));
  const stage = NodePath.join(work.path, "ready");
  await NodeFSP.mkdir(stage);
  const archive = NodePath.join(stage, "archive");
  await unpackPinnedTool(
    stage,
    { ...browser, title: "Chrome Headless Shell", hash: browser.sha256 },
    [shell],
    signal,
  );
  await NodeFSP.unlink(archive);
  await unpackPinnedTool(stage, media, ["ffmpeg", "ffprobe"], signal);
  await NodeFSP.unlink(archive);
  await checkTools(stage);
  signal.throwIfAborted();
  // Leave the old bundle untouched until both verified archives have been extracted.
  if (await toolsReady(destination)) return;
  await NodeFSP.rename(destination, NodePath.join(work.path, "incomplete")).catch(
    (error: NodeJS.ErrnoException) => {
      if (error.code !== "ENOENT") throw error;
    },
  );
  await NodeFSP.rename(stage, destination);
}
