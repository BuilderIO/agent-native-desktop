import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as DesktopConfig from "../app/DesktopConfig.ts";
import * as DesktopEnvironment from "../app/DesktopEnvironment.ts";
import * as CustomAppLocalSession from "./CustomAppLocalSession.ts";

it.layer(NodeServices.layer)("custom app local sessions", (it) => {
  it.effect("reads each registered preview's mode and treats a bare URL as labs", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-local-previews-" });
      yield* fs.makeDirectory(`${baseDir}/custom-apps`);
      yield* fs.writeFileString(
        `${baseDir}/custom-apps/local-previews.json`,
        JSON.stringify({
          "mail-2": "http://127.0.0.1:4321/mail-2",
          "content-2": { url: "http://127.0.0.1:4322/content-2", mode: "local-server" },
        }),
      );
      const environment = DesktopEnvironment.layer({
        dirname: "/repo/apps/desktop/src",
        homeDirectory: baseDir,
        platform: "darwin",
        processArch: "arm64",
        appVersion: "1.2.3",
        appPath: "/repo",
        isPackaged: true,
        resourcesPath: "/missing/resources",
        runningUnderArm64Translation: false,
      }).pipe(
        Layer.provide(
          Layer.mergeAll(NodeServices.layer, DesktopConfig.layerTest({ T3CODE_HOME: baseDir })),
        ),
      );
      const modes = yield* Effect.gen(function* () {
        const sessions = yield* CustomAppLocalSession.CustomAppLocalSession;
        return yield* Effect.forEach(
          [
            "http://127.0.0.1:4321/mail-2/inbox",
            "http://127.0.0.1:4322/content-2",
            "http://127.0.0.1:4322/content-2/_agent-native/session",
            "http://127.0.0.1:4322/mail-2",
            "http://127.0.0.1:4321/mail-22",
            "https://labs.agent-native.com/mail-2",
          ],
          sessions.previewMode,
        );
      }).pipe(
        Effect.provide(
          CustomAppLocalSession.layer.pipe(
            Layer.provide(Layer.mergeAll(environment, NodeServices.layer)),
          ),
        ),
      );
      expect(modes).toEqual(["labs", "local-server", "local-server", null, null, null]);
    }),
  );
});
