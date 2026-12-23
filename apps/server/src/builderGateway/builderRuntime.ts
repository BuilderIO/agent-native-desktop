// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-timers -- One-time npm install into the app's own state directory, run through Promise-based helpers.
/**
 * The agent runtime behind Builder.io. Users only ever see "Builder.io"; a packaged app runs the
 * pinned copy it carries in its own bundle, and only a dev checkout installs one beside the data.
 */
import * as NodeChildProcess from "node:child_process";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";

import * as HostProcess from "@t3tools/shared/HostProcess";
import {
  BUILDER_RUNTIME_ENTRY,
  BUILDER_RUNTIME_PACKAGE,
  BUILDER_RUNTIME_VERSION,
  builderRuntimeBinaryPath,
  bundledBuilderRuntimeEntry,
  renderBuilderRuntimeLauncher,
} from "@t3tools/shared/builderRuntime";

const INSTALL_TIMEOUT_MS = 5 * 60_000;
const OUTPUT_TAIL_BYTES = 2_000;

export { builderRuntimeBinaryPath, bundledBuilderRuntimeEntry };

/** Electron sets `process.resourcesPath`; plain Node leaves it undefined. */
const processResourcesPath = (): string | undefined => {
  const value: unknown = Reflect.get(process, "resourcesPath");
  return typeof value === "string" ? value : undefined;
};

const exists = async (path: string): Promise<boolean> =>
  NodeFSP.access(path).then(
    () => true,
    () => false,
  );

type SpawnNpm = (
  args: ReadonlyArray<string>,
  options: { readonly cwd: string; readonly platform: NodeJS.Platform },
) => NodeChildProcess.ChildProcess;

const spawnNpm: SpawnNpm = (args, options) =>
  NodeChildProcess.spawn("npm", [...args], {
    cwd: options.cwd,
    stdio: ["ignore", "ignore", "pipe"],
    shell: options.platform === "win32",
  });

function installRuntime(
  runtimeDir: string,
  platform: NodeJS.Platform,
  spawn: SpawnNpm,
): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(
      [
        "install",
        "--prefix",
        runtimeDir,
        "--ignore-scripts",
        "--no-audit",
        "--no-fund",
        `${BUILDER_RUNTIME_PACKAGE}@${BUILDER_RUNTIME_VERSION}`,
      ],
      { cwd: runtimeDir, platform },
    );
    let stderr = "";
    child.stderr?.setEncoding("utf8");
    child.stderr?.on("data", (chunk: string) => {
      stderr = (stderr + chunk).slice(-OUTPUT_TAIL_BYTES);
    });
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error("Setting up Builder.io took too long. Check your connection and retry."));
    }, INSTALL_TIMEOUT_MS);
    child.once("error", (cause: NodeJS.ErrnoException) => {
      clearTimeout(timer);
      reject(
        cause.code === "ENOENT"
          ? new Error("Builder.io needs Node.js 22 or newer on this computer.")
          : cause,
      );
    });
    child.once("close", (code) => {
      clearTimeout(timer);
      if (code === 0) resolve();
      else reject(new Error(`Could not set up Builder.io. ${stderr.trim()}`.trim()));
    });
  });
}

// The SDK also ships other executables. Give only the packaged Builder launcher
// a private fallback for rg, without writing to the signed app or Pi's tool cache.
async function bundledSearchBin(runtimeDir: string, entry: string): Promise<string | undefined> {
  const resources = NodePath.dirname(entry.slice(0, -BUILDER_RUNTIME_ENTRY.length));
  const sdkTool = (arch: string) =>
    NodePath.join("node_modules", "@cursor", `sdk-darwin-${arch}`, "bin", "rg");
  const rg = NodePath.join(resources, sdkTool(HostProcess.Architecture.defaultValue()));
  const bin = NodePath.join(runtimeDir, "search-bin");
  if (bin.includes(NodePath.delimiter)) return undefined;
  const link = NodePath.join(bin, "rg");
  try {
    if (!(await NodeFSP.stat(rg)).isFile()) return undefined;
    await NodeFSP.access(rg, NodeFSP.constants.X_OK);
    await NodeFSP.mkdir(bin, { recursive: true, mode: 0o700 });
    if (!(await NodeFSP.lstat(bin)).isDirectory()) return undefined;
    const files = await NodeFSP.readdir(bin);
    if (files.length > 0) {
      if (files.length !== 1 || files[0] !== "rg") return undefined;
      // The app may have moved since the previous launch. Never replace a regular file.
      const previous = await NodeFSP.readlink(link);
      if (previous === rg) return bin;
      // The link may be for the other architecture, e.g. after replacing an Intel build.
      const ours = ["arm64", "x64"].some((arch) => previous.endsWith(NodePath.sep + sdkTool(arch)));
      if (!ours) return undefined;
      await NodeFSP.unlink(link);
    }
    await NodeFSP.symlink(rg, link);
    return bin;
  } catch {
    // Missing or inaccessible SDK tools must not stop the runtime from starting.
    return undefined;
  }
}

/** Writes a launcher that runs the bundled runtime entry on the app's own Node. */
async function installBundledBuilderRuntime(
  runtimeDir: string,
  platform: NodeJS.Platform,
  entry: string,
): Promise<string> {
  const binary = builderRuntimeBinaryPath(runtimeDir, platform);
  await NodeFSP.mkdir(NodePath.dirname(binary), { recursive: true });
  const searchBin = await bundledSearchBin(runtimeDir, entry);
  await NodeFSP.writeFile(
    binary,
    renderBuilderRuntimeLauncher({ executable: process.execPath, entry, searchBin }, platform),
    { mode: 0o755 },
  );
  await NodeFSP.chmod(binary, 0o755);
  return binary;
}

const installing = new Map<string, Promise<string>>();

/** Installs the runtime once, then returns the path of its executable. */
export function ensureBuilderRuntime(
  runtimeDir: string,
  platform: NodeJS.Platform,
  spawn: SpawnNpm = spawnNpm,
  bundledEntry: string | undefined = bundledBuilderRuntimeEntry(processResourcesPath()),
): Promise<string> {
  const binary = builderRuntimeBinaryPath(runtimeDir, platform);
  const pending = installing.get(runtimeDir);
  if (pending) return pending;
  const started = (async () => {
    // A packaged app carries the runtime already, so it never needs npm or a Node.js install. Its
    // launcher is written beside the app's data, so nothing inside the signed bundle changes.
    if (bundledEntry !== undefined && (await exists(bundledEntry)))
      return await installBundledBuilderRuntime(runtimeDir, platform, bundledEntry);
    if (await exists(binary)) return binary;
    await NodeFSP.mkdir(runtimeDir, { recursive: true });
    const manifest = NodePath.join(runtimeDir, "package.json");
    if (!(await exists(manifest))) {
      await NodeFSP.writeFile(manifest, `${JSON.stringify({ private: true })}\n`);
    }
    await installRuntime(runtimeDir, platform, spawn);
    if (!(await exists(binary))) {
      throw new Error("Builder.io was installed but could not be started.");
    }
    return binary;
  })().finally(() => {
    installing.delete(runtimeDir);
  });
  installing.set(runtimeDir, started);
  return started;
}
