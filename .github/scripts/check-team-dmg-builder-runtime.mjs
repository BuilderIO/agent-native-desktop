// Runs the Builder.io runtime a packaged app carries, through the launcher the app writes, with no
// Node.js or npm on PATH: its version, then one RPC exchange over pipes with a TypeScript extension.
// Usage: node this.mjs <app binary> <app resources directory>
// oxlint-disable t3code/no-global-process-runtime -- A standalone CI script.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import {
  BUILDER_RUNTIME_VERSION,
  builderRuntimeBinaryPath,
  bundledBuilderRuntimeEntry,
  renderBuilderRuntimeLauncher,
} from "../../packages/shared/src/builderRuntime.ts";

const [executable, resources] = process.argv.slice(2).map((path) => NodePath.resolve(path));
if (!executable || !resources) throw new Error("Pass the app binary and its resources directory");

const platform = NodeOS.platform();
const home = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "builder runtime é "));
const launcher = builderRuntimeBinaryPath(NodePath.join(home, "state"), platform);
const extension = NodePath.join(home, "extension.ts");
const loaded = NodePath.join(home, "loaded");

const run = (args, input = "") => {
  const env = {
    HOME: home,
    USERPROFILE: home,
    TMPDIR: home,
    TEMP: home,
    TMP: home,
    PI_CODING_AGENT_DIR: NodePath.join(home, "agent"),
    PI_OFFLINE: "1",
    ...(platform === "win32"
      ? {
          SystemRoot: process.env.SystemRoot,
          ComSpec: process.env.ComSpec,
          PATHEXT: process.env.PATHEXT,
          PATH: `${process.env.SystemRoot}\\System32`,
        }
      : { PATH: "/usr/bin:/bin" }),
  };
  const options = { cwd: home, env, input, encoding: "utf8", timeout: 60_000 };
  // Batch files only start through cmd.exe, as the app starts them.
  const result =
    platform === "win32"
      ? NodeChildProcess.spawnSync([launcher, ...args].map((arg) => `"${arg}"`).join(" "), {
          ...options,
          shell: true,
        })
      : NodeChildProcess.spawnSync(launcher, args, options);
  if (result.status !== 0)
    throw new Error(
      `${args.join(" ")} exited ${result.status ?? result.signal}: ${result.error?.message ?? ""}${result.stderr}`,
    );
  return result.stdout.trim();
};

try {
  NodeFS.mkdirSync(NodePath.dirname(launcher), { recursive: true });
  // Windows installs under the user's own folder, so its name can put any character in these paths.
  const app = NodePath.join(home, "100% é (x86)");
  if (platform === "win32") NodeFS.symlinkSync(NodePath.dirname(executable), app, "junction");
  const installed = (path) =>
    platform === "win32"
      ? NodePath.join(app, NodePath.relative(NodePath.dirname(executable), path))
      : path;
  const entry = bundledBuilderRuntimeEntry(installed(resources));
  if (!entry) throw new Error("Expected a packaged entry");
  NodeFS.writeFileSync(
    launcher,
    renderBuilderRuntimeLauncher({ executable: installed(executable), entry }, platform),
    { mode: 0o755 },
  );
  const version = run(["--version"]);
  if (version !== BUILDER_RUNTIME_VERSION)
    throw new Error(`Expected runtime ${BUILDER_RUNTIME_VERSION}, got ${JSON.stringify(version)}`);

  NodeFS.writeFileSync(
    extension,
    `import { writeFileSync } from "node:fs";\nexport default (_pi: unknown): void => writeFileSync(${JSON.stringify(loaded)}, "");\n`,
  );
  const output = run(
    ["--mode", "rpc", "--no-session", "--extension", extension],
    `${JSON.stringify({ id: "check", type: "get_state" })}\n`,
  );
  const reply = output
    .split("\n")
    .map((line) => JSON.parse(line))
    .find((line) => line.id === "check");
  if (reply?.success !== true) throw new Error(`No RPC reply over stdin: ${output}`);
  if (!NodeFS.existsSync(loaded)) throw new Error("The TypeScript extension did not load");
  console.log(`Builder.io runtime ${version} runs on ${platform}-${process.arch} without Node.js`);
} finally {
  NodeFS.rmSync(home, { recursive: true, force: true, maxRetries: 5 });
}
