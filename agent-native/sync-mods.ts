/// <reference types="node" />
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import { syncStorePromos } from "./sync-store-promos.ts";

const root = import.meta.dirname;
const pin = NodePath.join(root, "mods/revision");
const current = NodeFS.readFileSync(pin, "utf8").trim();
const revision = process.argv[2] === "--revision" ? process.argv[3] : current;
if (!revision || !/^[0-9a-f]{40}$/.test(revision))
  throw new Error("Expected a full Agent Native commit");
const target = NodePath.join(root, "upstream");
const marker = NodePath.join(target, ".revision");
const hasSources = (dir: string) =>
  [
    "mods/source-lock.json",
    "packages/mods/desktop/store/app-gallery.json",
    "packages/mods/desktop/store/store-mod-order.json",
    "packages/mods/desktop/transaction.ts",
    "packages/mods/desktop/store/storeSearchIndex.json",
    "packages/mods/desktop/localWeb/types.ts",
    "packages/mods/src/native-apps.ts",
    "packages/mods/src/modSafety.ts",
    "packages/mods/src/modArchive.ts",
    "packages/core/src/app-config/native-capabilities.ts",
    "packages/core/src/manifest/routing.ts",
    "packages/browser-control-extension-core/src/lease-bound-control.ts",
  ].every((file) => NodeFS.existsSync(NodePath.join(dir, file)));
if (
  !NodeFS.existsSync(marker) ||
  NodeFS.readFileSync(marker, "utf8") !== revision ||
  !hasSources(target)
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
      "/packages/mods/src/native-apps.ts",
      "/packages/mods/src/modSafety.ts",
      "/packages/mods/src/modArchive.ts",
      "/packages/mods/tsconfig.json",
      "/packages/core/src/app-config/native-capabilities.ts",
      "/packages/core/src/manifest/routing.ts",
      "/packages/browser-control-extension-core/src/",
      "!/packages/browser-control-extension-core/src/*.test.ts",
    );
    git("fetch", "--quiet", "--filter=blob:none", "--no-tags", "--depth=1", "origin", revision);
    git("checkout", "--quiet", "--detach", revision);
    syncStorePromos(stage, git);
    NodeFS.rmSync(NodePath.join(stage, ".git"), { recursive: true });
    if (!hasSources(stage)) throw new Error("Incomplete Agent Native mod snapshot");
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
if (revision !== current) NodeFS.writeFileSync(pin, revision + "\n");
