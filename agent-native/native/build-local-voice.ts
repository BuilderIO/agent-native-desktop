import * as NodeChildProcess from "node:child_process";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";

export const LOCAL_VOICE_RUNTIME_REVISION = "5700f127e38dd53c4735ea23ef743b4b538eacd4";
export const LOCAL_VOICE_RESOURCE_FILES = [
  "local-voice-helper",
  "licenses/local-voice/MODEL-LICENSES.md",
  "licenses/local-voice/THIRD-PARTY-NOTICES.md",
  "licenses/local-voice/TRANSCRIBE-THIRD-PARTY-LICENSES.md",
] as const;

type CommandRunner = (command: string, args: string[]) => void | Promise<void>;
type SourceStatus = { revision: string; dirty: boolean };

function inspectGitSource(source: string): SourceStatus {
  const git = (args: string[]) =>
    NodeChildProcess.execFileSync("git", ["-C", source, ...args], { encoding: "utf8" }).trim();
  try {
    return {
      revision: git(["rev-parse", "HEAD"]),
      dirty: git(["status", "--porcelain"]).length > 0,
    };
  } catch {
    throw new Error("Local voice runtime source is unavailable");
  }
}

function assertPinnedCleanSource(source: string, inspect = inspectGitSource): string {
  const value = source.trim();
  if (!value) throw new Error("Set AGENT_NATIVE_VOICE_RUNTIME_SOURCE to a clean pinned checkout");
  const resolved = NodePath.resolve(value);
  const state = inspect(resolved);
  if (state.revision !== LOCAL_VOICE_RUNTIME_REVISION || state.dirty)
    throw new Error("Local voice runtime source must be clean at the pinned revision");
  return resolved;
}

async function assertStagedFiles(output: string) {
  for (const relative of LOCAL_VOICE_RESOURCE_FILES) {
    const path = NodePath.join(output, relative);
    const info = await NodeFSP.lstat(path).catch(() => undefined);
    if (!info?.isFile() || info.size === 0 || info.isSymbolicLink())
      throw new Error(`Local voice resource is missing or invalid: ${relative}`);
    if (relative === "local-voice-helper" && (info.mode & 0o111) === 0)
      throw new Error("Local voice helper is not executable");
  }
}

export async function buildLocalVoiceResources(options: {
  source: string | undefined;
  output: string;
  builderScript: string;
  inspectSource?: (source: string) => SourceStatus;
  run?: CommandRunner;
}): Promise<void> {
  const inspect = options.inspectSource ?? inspectGitSource;
  const source = assertPinnedCleanSource(options.source ?? "", inspect);
  const output = NodePath.resolve(options.output);
  await NodeFSP.mkdir(output, { recursive: true, mode: 0o700 });
  const run =
    options.run ??
    ((command, args) => {
      NodeChildProcess.execFileSync(command, args, { stdio: "inherit" });
    });
  await run(process.execPath, [NodePath.resolve(options.builderScript), source, output]);
  const afterBuild = assertPinnedCleanSource(source, inspect);
  if (afterBuild !== source) throw new Error("Local voice runtime source changed during build");
  await assertStagedFiles(output);
}
