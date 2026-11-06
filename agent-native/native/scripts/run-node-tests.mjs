#!/usr/bin/env node
// Runs every test file in agent-native/native: node:test files through `node --test`, vite-plus/test files through
// `vp test run <file...>`. Neither runner can load the other kind (node --test cannot resolve vitest, and a bare
// `vp test` here sweeps the node:test files and reports each as "No test suite found"), so the split is explicit and the
// script prints what it found, because a suite that silently shrinks is the same bug as one that never ran.
import * as NodeChildProcess from "node:child_process";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";

const root = NodePath.dirname(NodePath.dirname(NodeURL.fileURLToPath(import.meta.url)));
const SKIP_DIRS = new Set(["node_modules", "dist", "build", ".turbo", "vendor"]);

async function walk(dir) {
  const out = [];
  for (const entry of await NodeFSP.readdir(dir, { withFileTypes: true })) {
    if (entry.name.startsWith(".")) continue;
    const full = NodePath.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (SKIP_DIRS.has(entry.name)) continue;
      out.push(...(await walk(full)));
    } else if (entry.name.endsWith(".test.ts")) {
      out.push(full);
    }
  }
  return out;
}

const usesNodeTest = async (file) =>
  /from\s+["']node:test["']/.test(await NodeFSP.readFile(file, "utf8"));

const all = (await walk(root)).sort();
const nodeTestFiles = [];
for (const file of all) if (await usesNodeTest(file)) nodeTestFiles.push(file);
const vpFiles = all.filter((file) => !nodeTestFiles.includes(file));

if (nodeTestFiles.length === 0) {
  console.error("run-node-tests: no node:test files found under " + root);
  process.exit(1);
}

console.log(
  `run-node-tests: ${nodeTestFiles.length} node:test file(s) of ${all.length} test file(s)`,
);
for (const file of nodeTestFiles) console.log("  " + NodePath.relative(root, file));

const run = (command, args, cwd) =>
  new Promise((resolve) => {
    const child = NodeChildProcess.spawn(command, args, { cwd, stdio: "inherit" });
    child.on("error", () => resolve(127));
    child.on("exit", (code, signal) => resolve(signal ? 1 : (code ?? 1)));
  });

let failed = await run(process.execPath, ["--test", ...nodeTestFiles], root);
if (vpFiles.length > 0) {
  // `vp test run <file...>` from the repo root hands each file to its package's config; the package directory has none.
  const repoRoot = NodePath.dirname(NodePath.dirname(root));
  console.log(`run-node-tests: ${vpFiles.length} vp/vitest file(s) via vp test run`);
  const vpArgs = ["test", "run", ...vpFiles.map((file) => NodePath.relative(repoRoot, file))];
  const vpCode = await run("vp", vpArgs, repoRoot);
  if (vpCode !== 0) failed = vpCode;
}
process.exit(failed);
