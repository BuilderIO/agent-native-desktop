import * as NodeChildProcess from "node:child_process";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";
const root = NodePath.resolve(NodePath.dirname(NodeURL.fileURLToPath(import.meta.url)), "../..");
const output = process.argv[2];
if (!output) throw new Error("A macOS output directory is required");
await NodeFSP.mkdir(output, { recursive: true, mode: 0o700 });
const swift = NodePath.join(root, "agent-native/native/dictation/helper");
NodeChildProcess.execFileSync(
  "/usr/bin/swiftc",
  [
    NodePath.join(swift, "PastePlan.swift"),
    NodePath.join(swift, "main.swift"),
    "-O",
    "-o",
    NodePath.join(output, "agent-native-input-helper"),
  ],
  { stdio: "inherit" },
);
const manifest = NodePath.join(root, "agent-native/native/meetings/helper/Cargo.toml");
NodeChildProcess.execFileSync(
  "cargo",
  ["build", "--release", "--locked", "--manifest-path", manifest],
  { stdio: "inherit" },
);
await NodeFSP.copyFile(
  NodePath.join(NodePath.dirname(manifest), "target/release/agent-native-capture-helper"),
  NodePath.join(output, "agent-native-capture-helper"),
);
await NodeFSP.copyFile(
  NodePath.join(root, "agent-native/brand/assets/favicon.png"),
  NodePath.join(output, "tray.png"),
);
for (const file of ["agent-native-input-helper", "agent-native-capture-helper"])
  await NodeFSP.chmod(NodePath.join(output, file), 0o755);
console.log("Native helpers staged");
