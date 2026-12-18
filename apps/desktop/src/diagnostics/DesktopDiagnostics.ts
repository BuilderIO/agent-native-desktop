// @effect-diagnostics nodeBuiltinImport:off globalJsonInEffect:off - Reads the OS release for the summary; the summary is a plain object we build, pretty-printed for people.
import * as NodeOS from "node:os";

import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Electron from "electron";
import { msg } from "gt-i18n";

import * as DesktopEnvironment from "../app/DesktopEnvironment.ts";
import { makeComponentLogger } from "../app/DesktopObservability.ts";
import * as ElectronDialog from "../electron/ElectronDialog.ts";
import * as ElectronShell from "../electron/ElectronShell.ts";
import { m } from "../i18n/messages.ts";
import * as DesktopAppSettings from "../settings/DesktopAppSettings.ts";
import {
  buildZip,
  DIAGNOSTICS_LOG_GROUP_MAX_BYTES,
  joinNewestTail,
  scrubText,
  selectLogGroups,
  type ZipEntry,
} from "./DiagnosticsBundle.ts";

export class DesktopDiagnosticsExportError extends Schema.TaggedError<DesktopDiagnosticsExportError>()(
  "DesktopDiagnosticsExportError",
  {
    path: Schema.String,
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    return `Could not write the diagnostics bundle to ${this.path}.`;
  }
}

export class DesktopDiagnostics extends Context.Service<
  DesktopDiagnostics,
  {
    /** Asks where to save, writes one scrubbed .zip, and reveals it. None when cancelled. */
    readonly exportBundle: Effect.Effect<Option.Option<string>>;
  }
>()("@t3tools/desktop/diagnostics/DesktopDiagnostics") {}

const { logError, logInfo } = makeComponentLogger("desktop-diagnostics");

const OS_CRASH_REPORT = /^Agent-Native.*\.(?:ips|crash)$/;
const RECENT_CRASH_REPORTS = 3;
const SMALL_FILE_MAX_BYTES = 1024 * 1024;

const electronPath = (name: "logs" | "crashDumps" | "downloads") =>
  Effect.try({ try: () => Electron.app.getPath(name), catch: () => "unavailable" as const }).pipe(
    Effect.orElseSucceed(() => null),
  );

const readableOr = <A, E>(effect: Effect.Effect<A, E>, fallback: A) =>
  effect.pipe(Effect.orElseSucceed(() => fallback));

/** @public */
export const make = Effect.gen(function* () {
  const environment = yield* DesktopEnvironment.DesktopEnvironment;
  const fileSystem = yield* FileSystem.FileSystem;
  const dialog = yield* ElectronDialog.ElectronDialog;
  const shell = yield* ElectronShell.ElectronShell;
  const appSettings = yield* DesktopAppSettings.DesktopAppSettings;
  const { path } = environment;

  const decoder = new TextDecoder();
  const encoder = new TextEncoder();
  const textEntry = (name: string, text: string): ZipEntry => ({
    name,
    data: encoder.encode(scrubText(text, environment.homeDirectory)),
  });

  // Newest file first within one rotation group; the oldest kept file is cut to the byte cap.
  const collectLogGroup = Effect.fn("desktop.diagnostics.collectLogGroup")(function* (
    directory: string,
    group: string,
    files: readonly string[],
  ) {
    const chunks: Uint8Array[] = [];
    let total = 0;
    for (const file of files) {
      if (total >= DIAGNOSTICS_LOG_GROUP_MAX_BYTES) break;
      const bytes = yield* Effect.option(fileSystem.readFile(path.join(directory, file)));
      if (Option.isNone(bytes)) continue;
      chunks.push(bytes.value);
      total += bytes.value.byteLength;
    }
    if (chunks.length === 0) return [];
    return [
      textEntry(
        `logs/${group}`,
        decoder.decode(joinNewestTail(chunks, DIAGNOSTICS_LOG_GROUP_MAX_BYTES)),
      ),
    ];
  });

  const collectLogs = Effect.fn("desktop.diagnostics.collectLogs")(function* () {
    const names = yield* readableOr(fileSystem.readDirectory(environment.logDir), []);
    const entries = yield* Effect.forEach(selectLogGroups(names), (group) =>
      collectLogGroup(environment.logDir, group.group, group.files),
    );
    return entries.flat();
  });

  // Electron's own log folder holds updater and OS-level logs that differ from the server's.
  const collectElectronLogs = Effect.fn("desktop.diagnostics.collectElectronLogs")(function* () {
    const directory = yield* electronPath("logs");
    if (directory === null || directory === environment.logDir) return [];
    const names = yield* readableOr(fileSystem.readDirectory(directory), []);
    const entries = yield* Effect.forEach(
      names.filter((name) => name.endsWith(".log")),
      (name) => collectLogGroup(directory, name, [name]),
    );
    return entries
      .flat()
      .map((entry) => ({ ...entry, name: `logs/electron-${entry.name.slice(5)}` }));
  });

  // Dumps hold process memory, so only their names and dates are listed; macOS crash reports are text.
  const collectCrashInfo = Effect.fn("desktop.diagnostics.collectCrashInfo")(function* () {
    const crashDumps = yield* electronPath("crashDumps");
    const dumps =
      crashDumps === null
        ? []
        : yield* Effect.forEach(
            (yield* readableOr(fileSystem.readDirectory(crashDumps), [])).filter((name) =>
              name.endsWith(".dmp"),
            ),
            (name) =>
              fileSystem.stat(path.join(crashDumps, name)).pipe(
                Effect.map(
                  (info) =>
                    `${name}\t${Option.match(info.mtime, { onNone: () => "unknown time", onSome: (mtime) => mtime.toISOString() })}\t${info.size} bytes`,
                ),
                Effect.orElseSucceed(() => name),
              ),
          );
    const reportsDirectory =
      environment.platform === "darwin"
        ? path.join(environment.homeDirectory, "Library", "Logs", "DiagnosticReports")
        : null;
    const reportNames =
      reportsDirectory === null
        ? []
        : (yield* readableOr(fileSystem.readDirectory(reportsDirectory), []))
            .filter((name) => OS_CRASH_REPORT.test(name))
            .toSorted()
            .slice(-RECENT_CRASH_REPORTS);
    const reports = yield* Effect.forEach(reportNames, (name) =>
      Effect.gen(function* () {
        const file = path.join(reportsDirectory ?? "", name);
        const bytes = yield* fileSystem.readFile(file).pipe(Effect.option);
        if (Option.isNone(bytes)) return [];
        const text = decoder.decode(bytes.value.subarray(0, SMALL_FILE_MAX_BYTES));
        return [textEntry(`crash/${name}`, text)];
      }),
    );
    return [
      ...(dumps.length === 0
        ? []
        : [
            textEntry(
              "crash/crash-dumps.txt",
              `Crash dump files (contents are not included):\n${dumps.join("\n")}\n`,
            ),
          ]),
      ...reports.flat(),
    ];
  });

  const describeApp = Effect.fn("desktop.diagnostics.describeApp")(function* (
    files: readonly string[],
    exportedAt: string,
  ) {
    const settings = yield* appSettings.get;
    // Explicit allowlist: a new setting stays out of bundles until someone decides it is safe.
    const safeSettings = {
      localEnvironmentEnabled: settings.localEnvironmentEnabled,
      linuxPasswordStore: settings.linuxPasswordStore,
      mainWindowMaximized: settings.mainWindowMaximized,
      serverExposureMode: settings.serverExposureMode,
      tailscaleServeEnabled: settings.tailscaleServeEnabled,
      tailscaleServePort: settings.tailscaleServePort,
      updateChannel: settings.updateChannel,
      updateChannelConfiguredByUser: settings.updateChannelConfiguredByUser,
      wslBackendEnabled: settings.wslBackendEnabled,
      wslOnly: settings.wslOnly,
    };
    return {
      exportedAt,
      app: {
        name: environment.displayName,
        version: environment.appVersion,
        builtAt: environment.appBuiltAt ?? null,
        stage: environment.branding.stageLabel,
        packaged: environment.isPackaged,
      },
      system: {
        platform: environment.platform,
        osRelease: NodeOS.release(),
        arch: environment.processArch,
        runningUnderArm64Translation: environment.runtimeInfo.runningUnderArm64Translation,
      },
      runtime: {
        electron: process.versions.electron ?? null,
        chrome: process.versions.chrome ?? null,
        node: process.versions.node,
      },
      settings: safeSettings,
      files,
    };
  });

  const README = [
    "Agent-Native diagnostics",
    "",
    "This file was created by Help > Export Diagnostics. It holds app and system versions, a few app settings,",
    "and recent logs. Tokens, API keys, cookies, email addresses and your home folder path are removed from the logs.",
    "It does not include your chats, files, databases, sign-in data or memory snapshots.",
    "",
  ].join("\n");

  const exportBundle = Effect.gen(function* () {
    const exportedAt = DateTime.formatIso(yield* DateTime.now);
    const stamp = exportedAt.slice(0, 19).replaceAll(":", "-").replace("T", "-");
    const downloads =
      (yield* electronPath("downloads")) ?? path.join(environment.homeDirectory, "Downloads");
    const picked = yield* dialog.showSaveDialog({
      title: m(msg("Export Diagnostics")),
      defaultPath: path.join(
        downloads,
        `agent-native-diagnostics-${environment.appVersion}-${stamp}.zip`,
      ),
      filters: [{ name: m(msg("Zip archive")), extensions: ["zip"] }],
    });
    if (Option.isNone(picked)) return Option.none<string>();
    const target = picked.value;

    const entries = [
      ...(yield* collectLogs()),
      ...(yield* collectElectronLogs()),
      ...(yield* collectCrashInfo()),
    ];
    const summary = yield* describeApp(
      entries.map((entry) => entry.name),
      exportedAt,
    );
    const zip = buildZip([
      // Built from fixed text and the settings allowlist, so pattern scrubbing would only mangle values.
      { name: "README.txt", data: encoder.encode(README) },
      { name: "app-info.json", data: encoder.encode(`${JSON.stringify(summary, null, 2)}\n`) },
      ...entries,
    ]);
    yield* fileSystem
      .writeFile(target, zip)
      .pipe(Effect.mapError((cause) => new DesktopDiagnosticsExportError({ path: target, cause })));
    yield* logInfo("diagnostics bundle exported", { files: entries.length, bytes: zip.byteLength });
    yield* shell.showItemInFolder(target);
    return Option.some(target);
  }).pipe(
    Effect.withSpan("desktop.diagnostics.exportBundle"),
    Effect.catchCause((cause) =>
      logError("diagnostics export failed", { cause }).pipe(
        Effect.andThen(
          dialog
            .showMessageBox({
              type: "error",
              title: m(msg("Export Diagnostics")),
              message: m(msg("Could not export diagnostics.")),
              detail: m(msg("Please try saving to a different folder.")),
              buttons: [m(msg("OK"))],
            })
            .pipe(Effect.ignore),
        ),
        Effect.as(Option.none<string>()),
      ),
    ),
  );

  return DesktopDiagnostics.of({ exportBundle });
});

export const layer = Layer.effect(DesktopDiagnostics, make);
