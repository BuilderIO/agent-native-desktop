import * as NodeChildProcess from "node:child_process";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";
import { MINIMUM_MACOS } from "../../minimumMacOS.ts";

export const LOCAL_VOICE_RUNTIME_REVISION = "5700f127e38dd53c4735ea23ef743b4b538eacd4";
export const LOCAL_VOICE_NOTICES = [
  "THIRD-PARTY-NOTICES.md",
  "TRANSCRIBE-THIRD-PARTY-LICENSES.md",
  "MODEL-LICENSES.md",
] as const;

type SourceStatus = { revision: string; dirty: boolean };
type CommandRunner = (command: string, args: string[]) => void | Promise<void>;

function inspectSource(source: string): SourceStatus {
  const git = (args: string[]) =>
    NodeChildProcess.execFileSync("git", ["-C", source, ...args], { encoding: "utf8" }).trim();
  try {
    return {
      revision: git(["rev-parse", "HEAD"]),
      dirty: git(["status", "--porcelain"]).length > 0,
    };
  } catch {
    throw new Error("Local speech runtime source is unavailable");
  }
}

function requirePinnedSource(source: string, inspect = inspectSource): string {
  const resolved = NodePath.resolve(source);
  const state = inspect(resolved);
  if (state.revision !== LOCAL_VOICE_RUNTIME_REVISION || state.dirty)
    throw new Error("Local speech runtime source must be clean at the pinned revision");
  return resolved;
}

async function requireDiskFloor(path: string) {
  const disk = await NodeFSP.statfs(path);
  if (disk.bavail * disk.bsize < 15 * 1024 ** 3)
    throw new Error("Not enough disk space to build speech helper");
}

export async function buildLocalVoiceHelper(options: {
  source: string;
  output: string;
  temporaryRoot?: string;
  inspect?: (source: string) => SourceStatus;
  run?: CommandRunner;
}) {
  if (!options.source.trim())
    throw new Error("Pass a pinned runtime checkout and an output directory");
  const inspect = options.inspect ?? inspectSource;
  const source = requirePinnedSource(options.source, inspect);
  const output = NodePath.resolve(options.output);
  await NodeFSP.mkdir(output, { recursive: true, mode: 0o700 });
  await requireDiskFloor(output);

  const scratchRoot = NodePath.resolve(options.temporaryRoot ?? NodeOS.tmpdir());
  await NodeFSP.mkdir(scratchRoot, { recursive: true, mode: 0o700 });
  const scratch = await NodeFSP.mkdtemp(NodePath.join(scratchRoot, "agent-native-voice-build-"));
  try {
    await requireDiskFloor(scratch);
    const root = NodePath.dirname(NodeURL.fileURLToPath(import.meta.url));
    const build = NodePath.join(scratch, "local-voice-build");
    const run =
      options.run ??
      ((command, args) => {
        NodeChildProcess.execFileSync(command, args, { stdio: "inherit" });
      });
    await run("cmake", [
      "-S",
      root,
      "-B",
      build,
      `-DTRANSCRIBE_SOURCE_DIR=${source}`,
      "-DCMAKE_BUILD_TYPE=Release",
      `-DCMAKE_OSX_DEPLOYMENT_TARGET=${MINIMUM_MACOS}`,
    ]);
    await run("cmake", ["--build", build, "--target", "local-voice-helper", "-j", "2"]);
    const helper = NodePath.join(build, "local-voice-helper");
    const helperInfo = await NodeFSP.lstat(helper).catch(() => undefined);
    if (!helperInfo?.isFile() || helperInfo.size === 0 || helperInfo.isSymbolicLink())
      throw new Error("Local speech helper build produced no executable");

    const finalSourceStatus = inspect(source);
    if (finalSourceStatus.revision !== LOCAL_VOICE_RUNTIME_REVISION || finalSourceStatus.dirty)
      throw new Error("Local speech runtime source changed during build");

    await NodeFSP.copyFile(helper, NodePath.join(output, "local-voice-helper"));
    await NodeFSP.chmod(NodePath.join(output, "local-voice-helper"), 0o755);
    const notices = NodePath.join(output, "licenses", "local-voice");
    await NodeFSP.mkdir(notices, { recursive: true });
    const noticeSources = {
      "THIRD-PARTY-NOTICES.md": NodePath.join(root, "THIRD-PARTY-NOTICES.md"),
      "TRANSCRIBE-THIRD-PARTY-LICENSES.md": NodePath.join(
        root,
        "TRANSCRIBE-THIRD-PARTY-LICENSES.md",
      ),
      "MODEL-LICENSES.md": NodePath.join(root, "..", "MODEL-LICENSES.md"),
    };
    for (const file of LOCAL_VOICE_NOTICES)
      await NodeFSP.copyFile(noticeSources[file], NodePath.join(notices, file));
    console.log("Local speech helper staged without signing");
  } finally {
    await NodeFSP.rm(scratch, { recursive: true, force: true });
  }
}

const invokedScript = process.argv[1] ? NodePath.resolve(process.argv[1]) : "";
if (invokedScript === NodeURL.fileURLToPath(import.meta.url)) {
  const source = process.argv[2];
  const output = process.argv[3];
  if (!source || !output) throw new Error("Pass a pinned runtime checkout and an output directory");
  await buildLocalVoiceHelper({ source, output });
}
