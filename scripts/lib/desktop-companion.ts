// @effect-diagnostics nodeBuiltinImport:off -- Packaging validates only the explicitly supplied local bundle; it never discovers signing identities.
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import * as NodeChildProcess from "node:child_process";

export async function stageDesktopCompanion(source: string, target: string): Promise<void> {
  if (!NodePath.isAbsolute(source) || !NodePath.isAbsolute(target))
    throw new Error("Companion bundle paths must be absolute");
  const stat = await NodeFSP.lstat(source);
  if (
    !stat.isDirectory() ||
    stat.isSymbolicLink() ||
    stat.uid !== process.getuid?.() ||
    (stat.mode & 0o022) !== 0
  )
    throw new Error("Companion bundle must be an owned immutable directory");
  const root = await NodeFSP.realpath(source);
  if (
    root === target ||
    target.startsWith(root + NodePath.sep) ||
    root.startsWith(target + NodePath.sep)
  )
    throw new Error("Companion staging paths overlap");
  const verify = (bundle: string) => {
    const inspect = NodeChildProcess.spawnSync(
      "/usr/bin/plutil",
      ["-convert", "json", "-o", "-", NodePath.join(bundle, "Contents/Info.plist")],
      { encoding: "utf8", timeout: 10000, maxBuffer: 65536 },
    );
    if (inspect.status !== 0) throw new Error("Companion metadata unavailable");
    const info: unknown = JSON.parse(inspect.stdout);
    if (
      !info ||
      typeof info !== "object" ||
      !("CFBundleIdentifier" in info) ||
      info.CFBundleIdentifier !== "com.clips.tray" ||
      !("AgentNativeReturnProtocol" in info) ||
      info.AgentNativeReturnProtocol !== 1
    )
      throw new Error("Companion protocol unavailable");
    const signature = NodeChildProcess.spawnSync(
      "/usr/bin/codesign",
      ["-d", "--verbose=4", bundle],
      { encoding: "utf8", timeout: 10000, maxBuffer: 65536 },
    );
    if (signature.status !== 0 || !signature.stderr.split("\n").includes("Signature=adhoc"))
      throw new Error("Embedded local companion must use ad-hoc signing");
    const verified = NodeChildProcess.spawnSync(
      "/usr/bin/codesign",
      ["--verify", "--deep", "--strict", bundle],
      { encoding: "utf8", timeout: 30000, maxBuffer: 65536 },
    );
    if (verified.status !== 0) throw new Error("Companion integrity verification failed");
  };
  verify(root);
  await NodeFSP.mkdir(NodePath.dirname(target), { recursive: true });
  await NodeFSP.cp(root, target, { recursive: true, errorOnExist: true, force: false });
  verify(target);
}
