import * as NodeChildProcess from "node:child_process";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";

const source = process.argv[2];
const output = process.argv[3];
if (!source || !output) throw new Error("Pass a pinned runtime checkout and an output directory");
const revision = "5700f127e38dd53c4735ea23ef743b4b538eacd4";
const git = (args: string[]) =>
  NodeChildProcess.execFileSync("git", ["-C", source, ...args], { encoding: "utf8" }).trim();
if (
  git(["rev-parse", "HEAD"]) !== revision ||
  git(["status", "--porcelain", "--untracked-files=no"])
)
  throw new Error("Local speech runtime source must be clean at the pinned revision");
await NodeFSP.mkdir(output, { recursive: true, mode: 0o700 });
const disk = await NodeFSP.statfs(output);
if (disk.bavail * disk.bsize < 15 * 1024 ** 3)
  throw new Error("Not enough disk space to build speech helper");
const root = NodePath.dirname(NodeURL.fileURLToPath(import.meta.url));
const build = NodePath.join(output, "local-voice-build");
NodeChildProcess.execFileSync(
  "cmake",
  [
    "-S",
    root,
    "-B",
    build,
    `-DTRANSCRIBE_SOURCE_DIR=${NodePath.resolve(source)}`,
    "-DCMAKE_BUILD_TYPE=Release",
  ],
  { stdio: "inherit" },
);
NodeChildProcess.execFileSync(
  "cmake",
  ["--build", build, "--target", "local-voice-helper", "-j", "2"],
  { stdio: "inherit" },
);
await NodeFSP.copyFile(
  NodePath.join(build, "local-voice-helper"),
  NodePath.join(output, "local-voice-helper"),
);
await NodeFSP.chmod(NodePath.join(output, "local-voice-helper"), 0o755);
const notices = NodePath.join(output, "licenses", "local-voice");
await NodeFSP.mkdir(notices, { recursive: true });
for (const file of ["THIRD-PARTY-NOTICES.md", "TRANSCRIBE-THIRD-PARTY-LICENSES.md"])
  await NodeFSP.copyFile(NodePath.join(root, file), NodePath.join(notices, file));
console.log("Local speech helper staged without signing");

await NodeFSP.copyFile(
  NodePath.join(root, "..", "MODEL-LICENSES.md"),
  NodePath.join(notices, "MODEL-LICENSES.md"),
);
