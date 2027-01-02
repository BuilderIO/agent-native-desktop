import * as NodePath from "@effect/platform-node/NodePath";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import { vi } from "vite-plus/test";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";

import * as DesktopEnvironment from "./DesktopEnvironment.ts";
import * as DesktopConfig from "./DesktopConfig.ts";

const defaultInput = {
  dirname: "/repo/apps/desktop/dist-electron",
  homeDirectory: "/Users/alice",
  platform: "darwin",
  processArch: "arm64",
  appVersion: "0.0.22",
  appPath: "/Applications/Agent-Native.app/Contents/Resources/app.asar",
  isPackaged: false,
  resourcesPath: "/Applications/Agent-Native.app/Contents/Resources",
  runningUnderArm64Translation: false,
} satisfies DesktopEnvironment.MakeDesktopEnvironmentInput;

const layerEnvironment = (
  overrides: Partial<DesktopEnvironment.MakeDesktopEnvironmentInput> = {},
  env: Record<string, string | undefined> = {},
) =>
  DesktopEnvironment.layer({
    ...defaultInput,
    ...overrides,
  }).pipe(
    Layer.provide(
      Layer.mergeAll(NodeServices.layer, NodePath.layerPosix, DesktopConfig.layerTest(env)),
    ),
  );

const makeEnvironment = (
  overrides: Partial<DesktopEnvironment.MakeDesktopEnvironmentInput> = {},
  env: Record<string, string | undefined> = {},
) => DesktopEnvironment.DesktopEnvironment.pipe(Effect.provide(layerEnvironment(overrides, env)));

describe("DesktopEnvironment", () => {
  it.effect(
    "isolates proof Chromium data without changing the real home or ordinary app data",
    () =>
      Effect.gen(function* () {
        const isolated = yield* makeEnvironment(
          {},
          { AGENT_NATIVE_PROFILE_ROOT: "/proof/profile", T3CODE_HOME: "/proof/profile/.t3-proof" },
        );
        assert.equal(isolated.homeDirectory, defaultInput.homeDirectory);
        assert.equal(isolated.appDataDirectory, "/proof/profile/Library/Application Support");
        assert.equal(isolated.stateDir, "/proof/profile/.t3-proof/userdata");
        // An inherited platform root must not pull isolated data back into the real profile.
        const linux = yield* makeEnvironment(
          { platform: "linux" },
          { AGENT_NATIVE_PROFILE_ROOT: "/proof/profile", XDG_CONFIG_HOME: "/home/alice/.config" },
        );
        assert.equal(linux.appDataDirectory, "/proof/profile/.config");
        const windows = yield* makeEnvironment(
          { platform: "win32" },
          { AGENT_NATIVE_PROFILE_ROOT: "/proof/profile", APPDATA: "/Users/alice/AppData/Roaming" },
        );
        assert.equal(windows.appDataDirectory, "/proof/profile/AppData/Roaming");
        const normal = yield* makeEnvironment({}, { T3CODE_HOME: "/custom/state" });
        assert.equal(
          normal.appDataDirectory,
          defaultInput.homeDirectory + "/Library/Application Support",
        );
      }),
  );

  it.effect("uses the packaged Windows server sidecar as the backend root", () =>
    Effect.gen(function* () {
      const environment = yield* makeEnvironment({
        platform: "win32",
        isPackaged: true,
        appPath: "/install/resources/app.asar",
        resourcesPath: "/install/resources",
      });

      assert.equal(environment.appRoot, "/install/resources/app.asar");
      assert.equal(environment.serverRoot, "/install/resources/server.asar");
      assert.equal(
        environment.backendEntryPath,
        "/install/resources/server.asar/apps/server/dist/bin.mjs",
      );
      assert.equal(
        environment.clientAssetsDir,
        "/install/resources/server.asar/apps/server/dist/client",
      );
    }),
  );

  it("keeps the branded app name when proof mode is set before module initialization", async () => {
    vi.stubEnv("AGENT_NATIVE_PROOF_MODE", "1");
    vi.resetModules();
    try {
      const fresh = await import("./DesktopEnvironment.ts");
      const branding = fresh.resolveDesktopAppBranding({
        isDevelopment: false,
        appVersion: "1.2.3",
      });
      assert.equal(branding.baseName, "Agent-Native");
      assert.equal(branding.displayName, "Agent-Native");
      assert.equal(branding.stageLabel, "Alpha");
    } finally {
      vi.unstubAllEnvs();
      vi.resetModules();
    }
  });

  it.effect("keeps implicit development state separate from production state", () =>
    Effect.gen(function* () {
      const development = yield* makeEnvironment(
        {},
        { VITE_DEV_SERVER_URL: "http://localhost:5173" },
      );
      const production = yield* makeEnvironment();

      assert.equal(development.stateDir, "/Users/alice/.t3/dev");
      assert.equal(production.stateDir, "/Users/alice/.t3/userdata");
    }),
  );

  it("derives the ad-hoc display name from the one packaged product name the brand transform writes", () => {
    // agent-native/brand/brand.test.ts pins the same literal for the transform's output.
    assert.equal(DesktopEnvironment.AD_HOC_APP_NAME, "Agent-Native Dev");
    for (const [packagedProductName, displayName] of [
      ["Agent-Native Dev", "Agent-Native Dev"],
      ["Agent-Native", "Agent-Native"],
      [undefined, "Agent-Native"],
    ] as const) {
      const branding = DesktopEnvironment.resolveDesktopAppBranding({
        isDevelopment: false,
        appVersion: "0.2.0-dev.1",
        packagedProductName,
      });
      assert.equal(branding.baseName, "Agent-Native");
      assert.equal(branding.displayName, displayName);
    }
  });

  it.effect("renames only the ad-hoc build and keeps its state and identity paths", () =>
    Effect.gen(function* () {
      const production = yield* makeEnvironment({ packagedProductName: "Agent-Native" });
      const missing = yield* makeEnvironment();
      const adHoc = yield* makeEnvironment({ packagedProductName: "Agent-Native Dev" });

      assert.equal(production.displayName, "Agent-Native");
      assert.equal(missing.displayName, "Agent-Native");
      assert.equal(adHoc.displayName, "Agent-Native Dev");
      assert.equal(adHoc.branding.baseName, "Agent-Native");
      assert.equal(adHoc.stateDir, production.stateDir);
      assert.equal(adHoc.desktopSettingsPath, production.desktopSettingsPath);
    }),
  );

  // regression: #67749
  it.effect("expands a home-relative T3CODE_HOME the way the server does", () =>
    Effect.gen(function* () {
      const nested = yield* makeEnvironment({}, { T3CODE_HOME: "~/t3-data" });
      const bare = yield* makeEnvironment({}, { T3CODE_HOME: "~" });

      assert.equal(nested.stateDir, "/Users/alice/t3-data/userdata");
      assert.equal(bare.stateDir, "/Users/alice/userdata");
      // The AppImage link handler starts the app with this one.
      assert.deepEqual(nested.configuredT3Home, Option.some("/Users/alice/t3-data"));
    }),
  );

  it.effect("ignores a relative XDG_CONFIG_HOME", () =>
    Effect.gen(function* () {
      const environment = yield* makeEnvironment(
        { platform: "linux", homeDirectory: "/home/alice" },
        { XDG_CONFIG_HOME: "config" },
      );

      assert.equal(environment.appDataDirectory, "/home/alice/.config");
    }),
  );

  it.effect("opens the folder picker in a folder whose name ends in a space", () =>
    Effect.gen(function* () {
      const { resolvePickFolderDefaultPath } = yield* makeEnvironment();

      for (const [initialPath, expected] of [
        ["/Users/alice/project ", Option.some("/Users/alice/project ")],
        ["~/project ", Option.some("/Users/alice/project ")],
        ["   ", Option.none()],
      ] as const) {
        assert.deepEqual(resolvePickFolderDefaultPath({ initialPath }), expected);
      }
    }),
  );
});
