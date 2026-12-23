// oxlint-disable effecttsgo/node-builtin-import -- Desktop installs verified Mac tools inside Studio's read-only runtime.
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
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

// 0.10.42 passes port 0 at every call site. Give its composition server the
// single port allowed by Seatbelt, without exposing other local services.
const producer = "node_modules/hyperframes/dist/chunk-F76CP67F.js";
const signature = "function createFileServer(options) {";
const patched =
  signature + "\n  options = { ...options, port: Number(process.env.STUDIO_RENDER_PORT) };";

function toolsDirectory(runtime: string) {
  return NodePath.join(runtime, `export-${browser.version}-${ffmpegVersion}`);
}

export function exportEnvironment(runtime: string) {
  const destination = toolsDirectory(runtime);
  return {
    HYPERFRAMES_BROWSER_PATH: NodePath.join(destination, shell, "chrome-headless-shell"),
    HYPERFRAMES_FFMPEG_PATH: NodePath.join(destination, "ffmpeg"),
    HYPERFRAMES_FFPROBE_PATH: NodePath.join(destination, "ffprobe"),
    // HyperFrames' macOS Seatbelt mode uses a single process and a DevTools pipe.
    CODEX_SANDBOX: "seatbelt",
  };
}

export async function installExportTools(runtime: string, signal: AbortSignal) {
  signal.throwIfAborted();
  const destination = toolsDirectory(runtime);
  if ((await NodeFSP.lstat(destination).catch(() => undefined))?.isDirectory()) return;
  const file = NodePath.join(runtime, producer);
  const source = await NodeFSP.readFile(file, "utf8");
  if (!source.includes(signature)) throw new Error("Unexpected Studio render server.");
  const { bavail, bsize } = await NodeFSP.statfs(runtime);
  if (bavail * bsize < 600_000_000) throw new Error("Free 600 MB to install Studio export tools.");
  const stage = await NodeFSP.mkdtemp(NodePath.join(runtime, ".export-"));
  try {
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
    for (const tool of [NodePath.join(shell, "chrome-headless-shell"), "ffmpeg", "ffprobe"]) {
      await NodeFSP.access(NodePath.join(stage, tool), NodeFSP.constants.X_OK);
    }
    if (!source.includes(patched)) {
      const temp = NodePath.join(stage, "producer.js");
      await NodeFSP.writeFile(temp, source.replace(signature, patched), { signal });
      await NodeFSP.rename(temp, file);
    }
    signal.throwIfAborted();
    await NodeFSP.rename(stage, destination);
  } finally {
    await NodeFSP.rm(stage, { recursive: true, force: true });
  }
}
