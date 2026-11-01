import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";

if (!process.argv.includes("--assert") || !process.env.NATIVE_SOURCE_REPO) {
  console.error(
    "Usage: NATIVE_SOURCE_REPO=<repository> node agent-native/native/inventory-check.ts --assert",
  );
  process.exit(2);
}
const inventory = JSON.parse(
  NodeFS.readFileSync(new URL("./inventory.json", import.meta.url), "utf8"),
);
const tree = NodeChildProcess.execFileSync(
  "git",
  [
    "-C",
    process.env.NATIVE_SOURCE_REPO,
    "ls-tree",
    "-r",
    "-z",
    inventory.commit,
    "--",
    "packages/desktop-app/src/main/extensions",
    "packages/desktop-app/native/capture-helper",
    "packages/core/src/app-config/native-capabilities.ts",
    "packages/core/src/app-config/schema.ts",
    "packages/shared-app-config/index.ts",
  ],
  { encoding: "utf8" },
);
const objects = new Map(
  tree
    .split("\0")
    .filter(Boolean)
    .map((line) => {
      const match = /^(\d+) (\w+) ([a-f0-9]+)\t(.*)$/s.exec(line);
      if (!match) throw new Error("Invalid git tree entry");
      return [match[4], { mode: match[1], type: match[2], object: match[3] }];
    }),
);
const seen = new Set();
for (const entry of inventory.entries) {
  const actual = objects.get(entry.path);
  if (
    seen.has(entry.path) ||
    !actual ||
    actual.mode !== entry.mode ||
    actual.type !== entry.type ||
    actual.object !== entry.object
  ) {
    throw new Error(`Missing, duplicate or changed inventory entry: ${entry.path}`);
  }
  seen.add(entry.path);
}
for (const prefix of [
  "packages/desktop-app/src/main/extensions/",
  "packages/desktop-app/native/capture-helper/",
]) {
  for (const path of objects.keys())
    if (path.startsWith(prefix) && !seen.has(path))
      throw new Error(`Uninventoried source: ${path}`);
}
console.log(`Verified ${seen.size} entries at ${inventory.commit}`);
