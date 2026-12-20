// @effect-diagnostics nodeBuiltinImport:off -- Build-time import of the two public source directories.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

const root = import.meta.dirname;
const revision = NodeFS.readFileSync(NodePath.join(root, "mods/revision"), "utf8").trim();
if (!/^[0-9a-f]{40}$/.test(revision)) throw new Error("Expected a full Agent Native commit");
const target = NodePath.join(root, "upstream");
const marker = NodePath.join(target, ".revision");
if (
  !NodeFS.existsSync(marker) ||
  NodeFS.readFileSync(marker, "utf8") !== revision ||
  !NodeFS.existsSync(NodePath.join(target, "mods/source-lock.json")) ||
  !NodeFS.existsSync(NodePath.join(target, "packages/mods/desktop/transaction.ts"))
) {
  const stage = NodeFS.mkdtempSync(NodePath.join(root, ".mods-"));
  const git = (...args: string[]) =>
    NodeChildProcess.execFileSync("git", args, { cwd: stage, stdio: "inherit" });
  try {
    git("init", "-q");
    git("remote", "add", "origin", "https://github.com/BuilderIO/agent-native.git");
    git("config", "core.autocrlf", "false");
    git("config", "remote.origin.promisor", "true");
    git("config", "remote.origin.partialclonefilter", "blob:none");
    git(
      "sparse-checkout",
      "set",
      "--no-cone",
      "/mods/",
      "/packages/mods/desktop/",
      "/packages/mods/tsconfig.json",
    );
    git("fetch", "--quiet", "--filter=blob:none", "--no-tags", "--depth=1", "origin", revision);
    git("checkout", "--quiet", "--detach", revision);
    NodeFS.rmSync(NodePath.join(stage, ".git"), { recursive: true });
    if (
      !NodeFS.existsSync(NodePath.join(stage, "mods/source-lock.json")) ||
      !NodeFS.existsSync(NodePath.join(stage, "packages/mods/desktop/transaction.ts"))
    )
      throw new Error("Incomplete Agent Native mod snapshot");
    NodeFS.writeFileSync(NodePath.join(stage, ".revision"), revision);
    if (NodeFS.existsSync(target)) {
      if (!NodeFS.existsSync(marker))
        throw new Error("Refusing to replace an unmanaged upstream directory");
      const previous = stage + "-previous";
      NodeFS.renameSync(target, previous);
      try {
        NodeFS.renameSync(stage, target);
      } catch (error) {
        NodeFS.renameSync(previous, target);
        throw error;
      }
      NodeFS.rmSync(previous, { recursive: true });
    } else NodeFS.renameSync(stage, target);
  } finally {
    NodeFS.rmSync(stage, { recursive: true, force: true });
  }
}
