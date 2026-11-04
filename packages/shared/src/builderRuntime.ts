// @effect-diagnostics nodeBuiltinImport:off -- The packaged runtime layout is plain path strings; no Effect runtime is involved.
import * as NodePath from "node:path";

/**
 * Layout of the Builder.io agent runtime the app ships inside its own bundle. The build stages it
 * with these names and the server resolves it with the same ones, so the two can never drift.
 */
export const BUILDER_RUNTIME_PACKAGE = "@earendil-works/pi-coding-agent";
export const BUILDER_RUNTIME_VERSION = "1.5.0";
/** Folder inside the app's own Resources that carries this runtime. */
export const BUILDER_RUNTIME_RESOURCE_DIR = "builder-runtime";
export const BUILDER_RUNTIME_PACKAGE_DIR = `node_modules/${BUILDER_RUNTIME_PACKAGE}`;
/** The package's executable name; Windows gets a `.cmd` sibling. */
const BUILDER_RUNTIME_LAUNCHER_NAME = "pi";
/** The CLI entry the package's `bin` points at; its bundle carries every dependency. */
export const BUILDER_RUNTIME_ENTRY = `${BUILDER_RUNTIME_PACKAGE_DIR}/dist/bundle/cli.js`;
/** What npm would write for the package's `bin`, replaced at build time by a launcher on the app's own Node. */
export const BUILDER_RUNTIME_LAUNCHER = `node_modules/.bin/${BUILDER_RUNTIME_LAUNCHER_NAME}`;

/** Where a per-user install of the runtime would put its executable. */
export const builderRuntimeBinaryPath = (runtimeDir: string, platform: NodeJS.Platform): string =>
  NodePath.join(
    runtimeDir,
    "node_modules",
    ".bin",
    platform === "win32" ? `${BUILDER_RUNTIME_LAUNCHER_NAME}.cmd` : BUILDER_RUNTIME_LAUNCHER_NAME,
  );

/**
 * The runtime inside the app's own bundle, or undefined outside a packaged app. It runs on the
 * app's own executable (Electron under ELECTRON_RUN_AS_NODE), so no Node.js install is needed.
 */
export const bundledBuilderRuntimeBinary = (
  resourcesPath: string | undefined,
  platform: NodeJS.Platform,
): string | undefined =>
  resourcesPath === undefined || resourcesPath.length === 0
    ? undefined
    : NodePath.join(
        resourcesPath,
        BUILDER_RUNTIME_RESOURCE_DIR,
        "node_modules",
        ".bin",
        platform === "win32"
          ? `${BUILDER_RUNTIME_LAUNCHER_NAME}.cmd`
          : BUILDER_RUNTIME_LAUNCHER_NAME,
      );
