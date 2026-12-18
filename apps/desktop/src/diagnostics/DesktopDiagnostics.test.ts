// @effect-diagnostics nodeBuiltinImport:off - The exported archive is read back with yauzl.
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Yauzl from "yauzl";
import { vi } from "vite-plus/test";

const electronPaths = vi.hoisted(() => ({
  logs: "",
  crashDumps: "",
  downloads: "/Users/jane/Downloads",
}));
vi.mock("electron", () => ({
  app: { getPath: (name: "logs" | "crashDumps" | "downloads") => electronPaths[name] },
  dialog: {},
  shell: {},
}));

import * as DesktopConfig from "../app/DesktopConfig.ts";
import * as DesktopEnvironment from "../app/DesktopEnvironment.ts";
import * as ElectronDialog from "../electron/ElectronDialog.ts";
import * as ElectronShell from "../electron/ElectronShell.ts";
import * as DesktopAppSettings from "../settings/DesktopAppSettings.ts";
import { DIAGNOSTICS_LOG_GROUP_MAX_BYTES } from "./DiagnosticsBundle.ts";
import * as DesktopDiagnostics from "./DesktopDiagnostics.ts";

const readZip = (file: string) =>
  new Promise<Map<string, string>>((resolve, reject) => {
    Yauzl.open(file, { lazyEntries: true }, (error, zip) => {
      if (error) return reject(error);
      const files = new Map<string, string>();
      zip.on("error", reject);
      zip.on("end", () => resolve(files));
      zip.on("entry", (entry: Yauzl.Entry) => {
        zip.openReadStream(entry, (streamError, stream) => {
          if (streamError) return reject(streamError);
          const chunks: Buffer[] = [];
          stream.on("data", (chunk: Buffer) => chunks.push(chunk));
          stream.on("end", () => {
            files.set(entry.fileName, Buffer.concat(chunks).toString("utf8"));
            zip.readEntry();
          });
        });
      });
      zip.readEntry();
    });
  });

const makeDiagnostics = (
  baseDir: string,
  save: Option.Option<string>,
  revealed: Array<string>,
  shown: Array<string>,
) =>
  DesktopDiagnostics.make.pipe(
    Effect.provide(
      Layer.mergeAll(
        Layer.succeed(ElectronDialog.ElectronDialog, {
          ...ElectronDialog.make,
          showSaveDialog: (options) =>
            Effect.sync(() => {
              shown.push(options.defaultPath ?? "");
              return save;
            }),
        }),
        Layer.succeed(ElectronShell.ElectronShell, {
          ...ElectronShell.make,
          showItemInFolder: (path) => Effect.sync(() => void revealed.push(path)),
        }),
        DesktopAppSettings.layerTest(),
      ).pipe(
        Layer.provideMerge(
          DesktopEnvironment.layer({
            dirname: "/repo/apps/desktop/dist-electron",
            homeDirectory: "/Users/jane",
            platform: "linux",
            processArch: "arm64",
            appVersion: "1.2.3",
            appPath: "/repo",
            isPackaged: true,
            resourcesPath: "/repo/resources",
            runningUnderArm64Translation: false,
          }).pipe(
            Layer.provide(
              Layer.mergeAll(NodeServices.layer, DesktopConfig.layerTest({ T3CODE_HOME: baseDir })),
            ),
          ),
        ),
        Layer.provideMerge(NodeServices.layer),
      ),
    ),
  );

describe("DesktopDiagnostics", () => {
  it.effect("writes a scrubbed zip of allowlisted logs and reveals it", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const baseDir = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-diagnostics-" });
      const logDir = `${baseDir}/userdata/logs`;
      electronPaths.logs = `${baseDir}/electron-logs`;
      electronPaths.crashDumps = `${baseDir}/crashes`;
      yield* fileSystem.makeDirectory(logDir, { recursive: true });
      yield* fileSystem.makeDirectory(electronPaths.logs, { recursive: true });
      yield* fileSystem.makeDirectory(electronPaths.crashDumps, { recursive: true });

      const secretLine =
        '{"headers":{"authorization":"Bearer abcdef1234567890abcdef"},"user":"jane@example.com"}\n';
      const oldLine = `{"old":"${"x".repeat(1000)}"}\n`;
      yield* fileSystem.writeFileString(`${logDir}/server.trace.ndjson`, secretLine);
      yield* fileSystem.writeFileString(
        `${logDir}/server-child.log`,
        "started in /Users/jane/work\nOPENAI_API_KEY=sk-live-1234567890abcdef12345\n",
      );
      yield* fileSystem.writeFileString(`${logDir}/event-loop-stalls.ndjson`, "{}\n");
      // The live file is small; the cap keeps only the newest bytes across rotated backups.
      yield* fileSystem.writeFileString(`${logDir}/desktop.trace.ndjson`, "newest\n");
      yield* fileSystem.writeFileString(
        `${logDir}/desktop.trace.ndjson.1`,
        oldLine.repeat(Math.ceil(DIAGNOSTICS_LOG_GROUP_MAX_BYTES / oldLine.length) + 5),
      );
      yield* fileSystem.writeFileString(`${logDir}/server-1.heapsnapshot`, "HEAP SECRET");
      yield* fileSystem.writeFileString(`${baseDir}/userdata/statev2.sqlite`, "DB SECRET");
      yield* fileSystem.writeFileString(`${baseDir}/userdata/settings.json`, "SETTINGS SECRET");
      yield* fileSystem.writeFileString(`${logDir}/auth-token.json`, "TOKEN SECRET");
      yield* fileSystem.writeFileString(`${electronPaths.logs}/updater.log`, "update ok\n");
      yield* fileSystem.writeFileString(`${electronPaths.crashDumps}/abc.dmp`, "MEMORY SECRET");

      const revealed: string[] = [];
      const shown: string[] = [];
      const target = `${baseDir}/out.zip`;
      const diagnostics = yield* makeDiagnostics(baseDir, Option.some(target), revealed, shown);
      const result = yield* diagnostics.exportBundle;

      assert.deepEqual(result, Option.some(target));
      assert.deepEqual(revealed, [target]);
      assert.match(
        shown[0] ?? "",
        /^\/Users\/jane\/Downloads\/agent-native-diagnostics-1\.2\.3-.*\.zip$/,
      );

      const files = yield* Effect.promise(() => readZip(target));
      assert.deepEqual(
        [...files.keys()].toSorted(),
        [
          "README.txt",
          "app-info.json",
          "crash/crash-dumps.txt",
          "logs/desktop.trace.ndjson",
          "logs/electron-updater.log",
          "logs/event-loop-stalls.ndjson",
          "logs/server-child.log",
          "logs/server.trace.ndjson",
        ].toSorted(),
      );
      const everything = [...files.values()].join("\n");
      for (const secret of [
        "abcdef1234567890abcdef",
        "jane@example.com",
        "sk-live-1234567890abcdef12345",
        "/Users/jane",
        "HEAP SECRET",
        "DB SECRET",
        "SETTINGS SECRET",
        "TOKEN SECRET",
        "MEMORY SECRET",
      ]) {
        assert.notInclude(everything, secret);
      }
      assert.include(files.get("logs/server-child.log"), "started in ~/work");
      const desktopTrace = files.get("logs/desktop.trace.ndjson") ?? "";
      assert.isTrue(desktopTrace.endsWith("newest\n"));
      assert.isAtMost(desktopTrace.length, DIAGNOSTICS_LOG_GROUP_MAX_BYTES);

      const info = JSON.parse(files.get("app-info.json") ?? "{}");
      assert.equal(info.app.version, "1.2.3");
      assert.equal(info.system.platform, "linux");
      assert.notEqual(info.settings.linuxPasswordStore, "[redacted]");
      assert.equal(info.system.arch, "arm64");
      assert.isString(info.runtime.node);
      assert.hasAllKeys(info.settings, [
        "localEnvironmentEnabled",
        "linuxPasswordStore",
        "mainWindowMaximized",
        "serverExposureMode",
        "tailscaleServeEnabled",
        "tailscaleServePort",
        "updateChannel",
        "updateChannelConfiguredByUser",
        "wslBackendEnabled",
        "wslOnly",
      ]);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect("writes nothing when the save dialog is cancelled", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const baseDir = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-diagnostics-" });
      electronPaths.logs = `${baseDir}/electron-logs`;
      electronPaths.crashDumps = `${baseDir}/crashes`;
      const revealed: string[] = [];
      const diagnostics = yield* makeDiagnostics(baseDir, Option.none(), revealed, []);
      assert.deepEqual(yield* diagnostics.exportBundle, Option.none());
      assert.deepEqual(revealed, []);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );
});
