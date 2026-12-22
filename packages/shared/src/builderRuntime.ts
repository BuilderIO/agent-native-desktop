// oxlint-disable effecttsgo/node-builtin-import -- The packaged runtime layout is plain path strings; no Effect runtime is involved.
import * as NodePath from "node:path";

/**
 * Layout of the Builder.io agent runtime the app ships inside its own bundle. The build stages it
 * with these names and the server resolves it with the same ones, so the two can never drift.
 */
export const BUILDER_RUNTIME_PACKAGE = "@earendil-works/pi-coding-agent";
export const BUILDER_RUNTIME_VERSION = "1.5.0";
/** Folder inside the app's own Resources that carries this runtime. */
export const BUILDER_RUNTIME_RESOURCE_DIR = "builder-runtime";
/**
 * The pinned package's own files, copied out of its tarball root. It deliberately avoids a
 * `node_modules` folder: electron-builder excludes that name from what it copies into the app.
 */
const BUILDER_RUNTIME_PACKAGE_DIR = "package";
/** The package's executable name; Windows gets a `.cmd` sibling. */
const BUILDER_RUNTIME_LAUNCHER_NAME = "pi";
/** The CLI entry the package's `bin` points at, relative to the runtime root. */
export const BUILDER_RUNTIME_ENTRY = `${BUILDER_RUNTIME_PACKAGE_DIR}/dist/bundle/cli.js`;
/**
 * Modules the bundle still loads with `require()`: jiti, which loads the desktop's TypeScript Pi
 * extension. Without it every turn exits before it starts. Reached through NODE_PATH.
 */
export const BUILDER_RUNTIME_DEPS_DIR = "deps";

/** Where a per-user install of the runtime puts its executable. */
export const builderRuntimeBinaryPath = (runtimeDir: string, platform: NodeJS.Platform): string =>
  NodePath.join(
    runtimeDir,
    "node_modules",
    ".bin",
    platform === "win32" ? `${BUILDER_RUNTIME_LAUNCHER_NAME}.cmd` : BUILDER_RUNTIME_LAUNCHER_NAME,
  );

/**
 * The CLI entry inside the app's own bundle, or undefined outside a packaged app. Only macOS
 * carries it today, so every other platform keeps the per-user install.
 */
export const bundledBuilderRuntimeEntry = (
  resourcesPath: string | undefined,
  platform: NodeJS.Platform,
): string | undefined =>
  platform !== "darwin" || resourcesPath === undefined || resourcesPath.length === 0
    ? undefined
    : NodePath.join(resourcesPath, BUILDER_RUNTIME_RESOURCE_DIR, BUILDER_RUNTIME_ENTRY);

export const BUILDER_RUNTIME_LAUNCHER_MARKER =
  "Written by Agent-Native: runs the bundled Builder.io runtime on the app's own Node, so connecting it needs nothing installed.";

/**
 * A POSIX launcher for the bundled runtime. It never looks for `node` on PATH: `executable` is the
 * app's own binary, which is Node under `ELECTRON_RUN_AS_NODE`, and that variable is exported so
 * anything the runtime starts inherits it too.
 */
export const renderBuilderRuntimeLauncher = (input: {
  readonly executable: string;
  readonly entry: string;
  readonly searchBin?: string | undefined;
}): string =>
  [
    "#!/bin/sh",
    `# ${BUILDER_RUNTIME_LAUNCHER_MARKER}`,
    `executable=${shellWord(input.executable)}`,
    `entry=${shellWord(input.entry)}`,
    'if [ ! -x "$executable" ] || [ ! -f "$entry" ]; then',
    '  echo "Agent-Native has moved or been removed. Open it once to update the Builder.io runtime." >&2',
    "  exit 127",
    "fi",
    "ELECTRON_RUN_AS_NODE=1",
    "export ELECTRON_RUN_AS_NODE",
    `NODE_PATH=${shellWord(builderRuntimeDepsPath(input.entry))}\${NODE_PATH:+:$NODE_PATH}`,
    "export NODE_PATH",
    ...(input.searchBin
      ? [
          `search_bin=${shellWord(input.searchBin)}`,
          'if [ -f "$search_bin/rg" ] && [ -x "$search_bin/rg" ] &&',
          '   [ ! -f "${PI_CODING_AGENT_DIR:-$HOME/.pi/agent}/bin/rg" ] && ! command -v rg >/dev/null 2>&1; then',
          '  export PATH="${PATH:+$PATH:}$search_bin"',
          "fi",
        ]
      : []),
    'exec "$executable" "$entry" "$@"',
    "",
  ].join("\n");

/** The deps folder beside `package/` in the runtime root that holds `entry`. */
const builderRuntimeDepsPath = (entry: string): string =>
  NodePath.join(
    entry.slice(0, entry.length - BUILDER_RUNTIME_ENTRY.length),
    BUILDER_RUNTIME_DEPS_DIR,
  );

/** Single-quote a value for /bin/sh, the same way the desktop CLI shim does. */
const shellWord = (value: string): string => `'${value.replaceAll("'", `'"'"'`)}'`;
