// oxlint-disable effecttsgo/node-builtin-import -- Desktop bundling verifies pinned files on disk.
import "vite-plus/test/config";
import { packDrawDB } from "./scripts/pack-drawdb.ts";
import { readModPackage } from "../../agent-native/upstream/packages/mods/desktop/modPackage.ts";
import * as NodePath from "node:path";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";

import type { DesktopBridge } from "@t3tools/contracts/ipc";
import { defaultInclude, defineConfig } from "vite-plus";
import { Rolldown } from "vite-plus/pack";

import { isDesktopRuntimeExternalDependency } from "../../scripts/lib/desktop-external-packages.ts";
import { applyRepoEnv, relayBundleGuard } from "../../scripts/lib/public-config.ts";
import { testWorkerLimit } from "../../packages/shared/src/testing/workerLimit.ts";

const repoEnv = applyRepoEnv();
const domTests = [
  "src/preview/PickPreload.test.ts",
  "src/electron/GuestRecovery.test.ts",
  "src/electron/localWeb/codeServer.test.ts",
  "src/electron/localWeb/openclaw.test.ts",
  "src/electron/localWeb/openWebui.test.ts",
  "src/electron/localWeb/liveMods.test.ts",
  "src/electron/localWeb/plannotator.test.ts",
  "src/electron/localWeb/staticInteractions.test.ts",
  "src/electron/T3SidebarUpdate.test.ts",
];

// Install only bundle externals; the server bundle already carries its dependency tree.
const isMainProcessExternal = (id: string) =>
  id === "electron" || id.startsWith("electron/") || isDesktopRuntimeExternalDependency(id);
const shouldLaunchElectronAfterPack = process.env.T3CODE_DESKTOP_DEV === "1";
// tsdown runs onSuccess through a shell. dash forks instead of exec'ing the last command, which
// would leave an `sh` between `vp pack` and the supervisor and hide `vp pack` dying from it.
const devElectronCommand =
  // oxlint-disable-next-line t3code/no-global-process-runtime -- Build config has no Effect runtime.
  NodeOS.platform() === "win32"
    ? "node scripts/dev-electron.mjs"
    : "exec node scripts/dev-electron.mjs";
const clerkPublishableKey = repoEnv.T3CODE_CLERK_PUBLISHABLE_KEY?.trim();
const clerkJwtTemplate = repoEnv.T3CODE_CLERK_JWT_TEMPLATE?.trim();
const relayUrl = repoEnv.T3CODE_RELAY_URL?.trim();
const connectConfig: DesktopBridge["connectConfig"] =
  clerkPublishableKey && clerkJwtTemplate && relayUrl
    ? { clerkPublishableKey, clerkJwtTemplate, relayUrl }
    : null;
// GraphvizOnline reads the browser global while main.js parses a shared URL.
const lzString = NodePath.resolve(import.meta.dirname, "node_modules/lz-string");
const graphvizDefine = {
  __GRAPHVIZ_LZ_STRING__: JSON.stringify(
    "/* " +
      NodeFS.readFileSync(NodePath.join(lzString, "LICENSE"), "utf8") +
      " */\n" +
      NodeFS.readFileSync(NodePath.join(lzString, "libs/lz-string.min.js"), "utf8"),
  ),
};
const publicConfigDefine = {
  __T3CODE_BUILD_CLERK_PUBLISHABLE_KEY__: JSON.stringify(clerkPublishableKey ?? ""),
  __T3CODE_BUILD_CONNECT_CONFIG__: JSON.stringify(connectConfig),
};

// vp pack uses Rolldown directly, without Vite's ?raw loader.
const rawAssets: Rolldown.Plugin = {
  name: "t3code:raw-assets",
  async load(id) {
    if (!id.endsWith("?raw")) return null;
    const file = id.slice(0, -4);
    this.addWatchFile(file);
    return { code: await this.fs.readFile(file, { encoding: "utf8" }), moduleType: "text" };
  },
};

const PAGE_WORLD_MODULE = /[\\/]src[\\/]preview[\\/]PageWorld\.ts$/;

/**
 * The preview preload passes `installPageWorld` to `contextBridge.executeInMainWorld`, which runs
 * the function's source text in the page. Inline the module's imports into the function body so
 * that text is complete on its own.
 */
const pageWorldFunction = (): Rolldown.Plugin => ({
  name: "t3code:preview-page-world",
  async load(id) {
    if (!PAGE_WORLD_MODULE.test(id)) return null;
    const bundle = await Rolldown.rolldown({ input: id, platform: "browser" });
    try {
      const { output } = await bundle.generate({ format: "iife", name: "pageWorld" });
      for (const file of await bundle.watchFiles) this.addWatchFile(file);
      return `export function installPageWorld(host) {\n${output[0].code}\nreturn pageWorld.installPageWorld(host);\n}\n`;
    } finally {
      await bundle.close();
    }
  },
});

export default defineConfig({
  define: graphvizDefine,
  run: {
    tasks: {
      build: {
        command:
          "node scripts/build-browser-secret.mjs && node scripts/build-apple-speech.mjs && node scripts/build-preview-annotation-css.mjs && vp pack",
        dependsOn: ["t3#build"],
        cache: false,
      },
      // CI bundle jobs skip the Linux browser secret helper; packaging stages one per arch.
      "build:bundle": {
        command: "node scripts/build-preview-annotation-css.mjs && vp pack",
        dependsOn: ["t3#build"],
        cache: false,
      },
      dev: {
        command:
          "node scripts/build-browser-secret.mjs && node scripts/build-apple-speech.mjs && node scripts/build-preview-annotation-css.mjs && cross-env T3CODE_DESKTOP_DEV=1 vp pack --watch",
        dependsOn: ["t3#build"],
        cache: false,
      },
      "dev:bundle": {
        command:
          "node scripts/build-browser-secret.mjs && node scripts/build-apple-speech.mjs && node scripts/build-preview-annotation-css.mjs && vp pack --watch",
        cache: false,
      },
      "dev:electron": {
        command: "node scripts/dev-electron.mjs",
        dependsOn: ["t3#build"],
        cache: false,
      },
      test: {
        command: "vp test run --passWithNoTests",
        cache: {
          // Vitest reads and rewrites these caches while running otherwise unchanged tests.
          input: [{ auto: true }, "!**/node_modules/.vite/**", "!**/node_modules/.vitest-cache/**"],
          output: [],
          untrackedEnv: ["GITHUB_ACTIONS", "GITHUB_STEP_SUMMARY"],
        },
      },
    },
  },
  pack: [
    {
      format: "cjs",
      outDir: "dist-electron",
      dts: false,
      sourcemap: true,
      outExtensions: () => ({ js: ".cjs" }),
      define: { ...publicConfigDefine, ...graphvizDefine },
      // Main only uses a small set of schemas; avoid pulling unused client/RPC re-exports at boot.
      inputOptions: {
        treeshake: {
          moduleSideEffects: [
            { test: /[\\/]packages[\\/]contracts[\\/]src[\\/][^\\/]+\.ts$/, sideEffects: false },
            {
              test: /[\\/]packages[\\/]client-runtime[\\/]src[\\/][^\\/]+[\\/]index\.ts$/,
              sideEffects: false,
            },
          ],
        },
      },
      outputOptions: { codeSplitting: false },
      entry: ["src/main.ts"],
      plugins: [
        relayBundleGuard(),
        {
          name: "desktop:drawdb",
          writeBundle({ dir }) {
            if (!dir) throw new Error("Missing Desktop output directory");
            packDrawDB(NodePath.join(dir, "drawdb"));
          },
        },
        {
          name: "desktop:packaged-patch",
          buildStart() {
            const root = NodePath.resolve(import.meta.dirname, "../../agent-native/upstream/mods");
            const lock = NodePath.join(root, "source-lock.json");
            this.addWatchFile(lock);
            const pins: Record<string, string> = JSON.parse(NodeFS.readFileSync(lock, "utf8"));
            for (const [path, pin] of Object.entries(pins)) {
              const dir = NodePath.join(root, path);
              const { manifest, digest } = readModPackage(dir);
              if (
                digest !== pin ||
                manifest.kind !== "source" ||
                path !== manifest.app + "/" + manifest.id
              )
                throw new Error("Review updated mod package " + path);
              for (const file of [
                "README.md",
                "changes.patch",
                "mod.json",
                manifest.icon,
                manifest.promoTile,
                ...manifest.screenshots,
                ...(manifest.video ? [manifest.video] : []),
              ])
                this.addWatchFile(NodePath.join(dir, file));
            }
          },
        },
        rawAssets,
      ],
      clean: true,
      deps: {
        alwaysBundle: (id) => !id.startsWith("node:") && !isMainProcessExternal(id),
        neverBundle: isMainProcessExternal,
        onlyBundle: false,
      },
      onSuccess: shouldLaunchElectronAfterPack
        ? `node scripts/build-clips-ui.ts && node scripts/build-ghostty-hud-ui.ts && ${devElectronCommand}`
        : "node scripts/build-clips-ui.ts && node scripts/build-ghostty-hud-ui.ts",
    },
    {
      format: "cjs",
      outDir: "dist-electron",
      dts: false,
      sourcemap: true,
      outExtensions: () => ({ js: ".cjs" }),
      define: publicConfigDefine,
      plugins: [relayBundleGuard()],
      entry: [
        "src/app/DesktopWaylandOutputWorker.ts",
        "src/backend/DesktopBackendRecoveryWorker.ts",
        "src/electron/WindowsForegroundFocusWorker.ts",
        "src/snapShot/GlobalShiftShortcutWorker.ts",
        "src/snapShot/RegionSnapShotWorker.ts",
        "src/snapShot/SnapShotAccessibilityWorker.ts",
      ],
      clean: false,
      deps: {
        alwaysBundle: (id) => !id.startsWith("node:") && !isMainProcessExternal(id),
        neverBundle: isMainProcessExternal,
        onlyBundle: false,
      },
    },
    {
      // boot.cjs requires the other two at runtime, so all three stay separate files.
      format: "cjs",
      outDir: "dist-electron",
      dts: false,
      sourcemap: true,
      outExtensions: () => ({ js: ".cjs" }),
      entry: ["src/boot.ts", "src/compileCache.ts", "src/serverCompileCache.ts"],
      clean: false,
      deps: {
        alwaysBundle: (id) => id === "@agent-native/shell/appUrlOverrides",
        neverBundle: (id) => id === "./main.cjs" || id === "./compileCache.cjs",
      },
    },
    {
      format: "cjs",
      outDir: "dist-electron",
      dts: false,
      sourcemap: true,
      outExtensions: () => ({ js: ".cjs" }),
      define: publicConfigDefine,
      plugins: [relayBundleGuard()],
      entry: ["src/preload.ts"],
      deps: {
        // Bundle runtime imports because sandboxed preloads cannot resolve them inside ASAR.
        alwaysBundle: (id) =>
          id === "@agent-native/shell/t3Guest" ||
          id === "@agent-native/shell/workspaceBridge" ||
          id === "@t3tools/shared/localWebApps" ||
          id === "@clerk/electron" ||
          id.startsWith("@clerk/electron/"),
      },
    },
    {
      format: "cjs",
      outDir: "dist-electron",
      dts: false,
      sourcemap: true,
      outExtensions: () => ({ js: ".cjs" }),
      entry: ["src/preview-pick-preload.ts"],
      plugins: [pageWorldFunction()],
      deps: {
        alwaysBundle: (id) => id === "@t3tools/shared/keybindingMatching",
      },
    },
    {
      format: "cjs",
      outDir: "dist-electron",
      dts: false,
      sourcemap: true,
      outExtensions: () => ({ js: ".cjs" }),
      entry: ["src/preview-pip-preload.ts"],
    },
    {
      // Sandboxed preloads must be self-contained, without shared runtime chunks.
      format: "cjs",
      outDir: "dist-electron",
      dts: false,
      sourcemap: true,
      outExtensions: () => ({ js: ".cjs" }),
      entry: ["src/mac-permission-preload.ts"],
    },
    {
      // Session preload: runs beside any guest preload, so it stays self-contained.
      format: "cjs",
      outDir: "dist-electron",
      dts: false,
      sourcemap: true,
      outExtensions: () => ({ js: ".cjs" }),
      entry: ["src/passkeys-unavailable-preload.ts"],
    },
    {
      format: "cjs",
      outDir: "dist-electron",
      dts: false,
      sourcemap: true,
      outExtensions: () => ({ js: ".cjs" }),
      entry: ["src/meeting-recording-preload.ts"],
    },
    {
      // Sandboxed preloads must be self-contained, without shared runtime chunks.
      format: "cjs",
      outDir: "dist-electron",
      dts: false,
      sourcemap: true,
      outExtensions: () => ({ js: ".cjs" }),
      entry: ["src/inline-app-preload.ts"],
      deps: {
        alwaysBundle: (id) => id === "@t3tools/shared/inlineApp",
      },
    },
    {
      format: "cjs",
      outDir: "dist-electron",
      dts: false,
      sourcemap: true,
      outExtensions: () => ({ js: ".cjs" }),
      entry: ["src/local-save-preload.ts"],
    },
    {
      format: "cjs",
      outDir: "dist-electron",
      dts: false,
      sourcemap: true,
      outExtensions: () => ({ js: ".cjs" }),
      entry: ["src/code-server-preload.ts"],
    },
    {
      format: "cjs",
      outDir: "dist-electron",
      dts: false,
      sourcemap: true,
      outExtensions: () => ({ js: ".cjs" }),
      entry: ["src/t3-appearance-preload.ts"],
    },
    {
      format: "cjs",
      outDir: "dist-electron",
      dts: false,
      sourcemap: true,
      outExtensions: () => ({ js: ".cjs" }),
      entry: ["src/t3-guest-preview-preload.ts"],
      plugins: [pageWorldFunction()],
    },
    {
      format: "cjs",
      outDir: "dist-electron",
      dts: false,
      sourcemap: true,
      outExtensions: () => ({ js: ".cjs" }),
      entry: ["src/native/display-capture-preload.ts"],
    },
    {
      // Floating meeting surfaces are sandboxed renderers that need exactly one bridge: the pointer
      // report. A separate preload keeps every other bridge out of a click-through window.
      format: "cjs",
      outDir: "dist-electron",
      dts: false,
      sourcemap: true,
      outExtensions: () => ({ js: ".cjs" }),
      entry: ["src/native/floating-pointer-preload.ts"],
    },
    {
      format: "cjs",
      outDir: "dist-electron",
      dts: false,
      sourcemap: true,
      outExtensions: () => ({ js: ".cjs" }),
      entry: ["src/ghostty-hud-preload.ts"],
    },
    {
      format: "cjs",
      outDir: "dist-electron/clips",
      dts: false,
      sourcemap: true,
      outExtensions: () => ({ js: ".cjs" }),
      entry: ["src/native/clips/preload.ts"],
      clean: false,
      deps: { neverBundle: (id) => id === "electron" },
    },
  ],
  test: {
    ...testWorkerLimit(),
    // The Windows lane runs workspace suites concurrently; filesystem-heavy
    // desktop integration tests can exceed Vitest's 5 second default there.
    testTimeout: 15_000,
    // `require("electron")` downloads a missing binary, so concurrent workers race to
    // extract it into the same dist/. Install it once before any worker starts.
    globalSetup: ["./scripts/ensure-electron-runtime.mjs"],
    projects: [
      {
        extends: true,
        test: {
          name: "unit",
          include: [...defaultInclude, "../../native/kde-snap-shot/src/*.test.ts"],
          exclude: ["**/node_modules/**", ...domTests, "src/electron/agent-share-url.test.ts"],
          setupFiles: [
            "../../packages/shared/src/testing/longTempDir.ts",
            "../../packages/shared/src/testing/providerEnv.ts",
            "../../packages/shared/src/testing/gitEnv.ts",
          ],
        },
      },
      {
        extends: true,
        test: {
          name: "dom",
          include: domTests,
          // Guest preloads run in the page; these tests drive them against a DOM.
          environment: "jsdom",
          setupFiles: [
            "../../packages/shared/src/testing/providerEnv.ts",
            "../../packages/shared/src/testing/gitEnv.ts",
          ],
        },
      },
    ],
  },
});
