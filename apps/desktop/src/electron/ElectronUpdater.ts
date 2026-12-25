// oxlint-disable effecttsgo/node-builtin-import -- Runs the same shell command electron-updater would, without blocking.
import * as NodeChildProcess from "node:child_process";
import * as NodeOS from "node:os";

import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";

import * as Electron from "electron";
import { AppImageUpdater, autoUpdater, DebUpdater, MacUpdater } from "electron-updater";

import * as HostProcess from "@t3tools/shared/HostProcess";

import { configureQaUpdater, type QaUpdaterResult } from "./QaUpdateConfiguration.ts";
import { drainT3Writes } from "./T3AppearanceStore.ts";
import { drivePlatformInstall } from "./PlatformInstallFallback.ts";
import { qaRelaunchMarkerPath } from "./QaUpdateRelaunch.ts";

type AutoUpdater = typeof autoUpdater;
type SpawnLog = (cmd: string, args?: Array<string>, ...rest: Array<unknown>) => Promise<boolean>;

// Electron holds the AppImage runtime's keepalive pipe and some files without O_CLOEXEC; a
// relaunched AppImage inherits them, so old runtimes and FUSE mounts never exit. bash (AppRun
// already needs it; dash cannot close multi-digit fds) closes them before exec'ing the AppImage.
// -p skips BASH_ENV and exported functions in the helper only; the AppImage still receives both.
const CLOSE_INHERITED_FDS_THEN_EXEC =
  'for fd in /proc/self/fd/*; do fd=${fd##*/}; case $fd in *[!0-9]*|[012]) ;; *) eval "exec $fd>&-" ;; esac; done; exec "$@"';

const relaunchWithoutInheritedDescriptors = (updater: AppImageUpdater) => {
  const spawnLog = (AppImageUpdater.prototype as unknown as { spawnLog: SpawnLog }).spawnLog;
  (updater as unknown as { spawnLog: SpawnLog }).spawnLog = function (cmd, args = [], ...rest) {
    return spawnLog.call(
      this,
      "bash",
      ["-p", "-c", CLOSE_INHERITED_FDS_THEN_EXEC, cmd, cmd, ...args],
      ...rest,
    );
  };
};

const QA_UPDATE_FLAG = "--agent-native-proof-update";

const PLATFORM_INSTALL_FALLBACK_MS = 20_000;

// In electron-updater 6.8.9 MacUpdater.quitAndInstall() before Squirrel is ready adds a
// permanent native listener, even on failure. Own that wait so recovery can cancel it.
// Keep the ordinary handoff for updaters without this staging state.
function pendingMacInstall(platform: NodeJS.Platform) {
  if (platform !== "darwin" || !autoUpdater.autoInstallOnAppQuit) return;
  const mac = autoUpdater as AutoUpdater & {
    readonly squirrelDownloadedUpdate?: boolean;
    readonly nativeUpdater?: Electron.AutoUpdater;
  };
  const native = mac.nativeUpdater;
  if (!native || mac.squirrelDownloadedUpdate !== false) return;
  return Effect.callback<void>((resume) => {
    const ready = () => resume(Effect.void);
    if (mac.squirrelDownloadedUpdate) ready();
    else native.once("update-downloaded", ready);
    return Effect.sync(() => native.removeListener("update-downloaded", ready));
  });
}

// MacUpdater forwards the same native error object through its general error channel.
const stagingErrors = new WeakSet<Error>();
export function isMacStagingError(cause: unknown) {
  return cause instanceof Error && stagingErrors.has(cause);
}

// MacUpdater never clears squirrelDownloadedUpdate after the first download, so a later download
// looks staged while Squirrel.Mac still replaces the old bundle and an install relaunches the old
// version. Clear it when the file is handed to Squirrel; Squirrel's own event sets it again.
// First in line, so no other listener starts an install against the stale flag.
const trackSquirrelRestaging = Effect.acquireRelease(
  Effect.sync(() => {
    const mac = autoUpdater as unknown as {
      squirrelDownloadedUpdate?: boolean;
      readonly nativeUpdater?: Electron.AutoUpdater;
      prependListener: (eventName: string, listener: () => void) => void;
      removeListener: (eventName: string, listener: () => void) => void;
    };
    if (!("squirrelDownloadedUpdate" in mac)) return undefined;
    const restage = () => {
      mac.squirrelDownloadedUpdate = false;
    };
    const failed = (error: Error) => {
      if (!mac.squirrelDownloadedUpdate) stagingErrors.add(error);
    };
    mac.nativeUpdater?.prependListener("error", failed);
    mac.prependListener("update-downloaded", restage);
    return () => {
      mac.nativeUpdater?.removeListener("error", failed);
      mac.removeListener("update-downloaded", restage);
    };
  }),
  (release) => Effect.sync(() => release?.()),
);

export interface PlatformInstallFallbackOptions {
  readonly platform: NodeJS.Platform;
  readonly pending: Effect.Effect<void> | undefined;
  readonly delayMs?: number;
  readonly drain?: () => Promise<void>;
  readonly drive?: () => {
    readonly driven: "none" | "staging" | "unavailable";
    readonly error?: string;
  };
  readonly canProceed?: Effect.Effect<boolean>;
  readonly onDeferred?: Effect.Effect<void>;
  readonly onError?: (error: Error) => void;
}

export function schedulePlatformInstallFallback({
  platform,
  pending,
  delayMs = PLATFORM_INSTALL_FALLBACK_MS,
  drain = drainT3Writes,
  drive = () => drivePlatformInstall(platform, autoUpdater),
  canProceed,
  onDeferred,
  onError = (error) => {
    autoUpdater.emit("error", error, error.message);
  },
}: PlatformInstallFallbackOptions): Effect.Effect<void, never, Scope.Scope> {
  if (platform !== "darwin") return Effect.void;
  // A staged handoff keeps its bounded fallback. An unfinished one must never enqueue a
  // second quit or leave the backends stopped indefinitely.
  return Effect.gen(function* () {
    if (pending) {
      const ready = yield* pending.pipe(Effect.timeoutOption(delayMs));
      if (Option.isNone(ready)) {
        onError(new Error("Timed out waiting for native update staging."));
        return;
      }
    } else {
      yield* Effect.sleep(delayMs);
    }
    yield* Effect.promise(drain);
    if (canProceed && !(yield* canProceed)) {
      if (onDeferred) yield* onDeferred;
      return;
    }
    const result = drive();
    if (result.error !== undefined || result.driven === "unavailable") {
      onError(new Error(result.error ?? "Platform installer unavailable"));
    }
  }).pipe(Effect.forkScoped, Effect.asVoid);
}

/** Mark this bundle as an isolated QA copy so a platform-installer relaunch cannot open the
 * daily profile. Returns false when the marker cannot be written, in which case the caller keeps
 * the conservative QA behaviour instead of risking a relaunch outside the isolated profile. */
function writeQaRelaunchMarker(execPath: string): boolean {
  const marker = qaRelaunchMarkerPath(execPath);
  if (marker === null) return false;
  try {
    require("node:fs").writeFileSync(marker, "qa-relaunch\n", { mode: 0o600 });
    return true;
  } catch {
    return false;
  }
}

// Configure the isolated QA updater cache only on a strictly validated QA launch.
// Normal launches (no QA flag) are a pure no-op: this function requires nothing,
// reads no files, and mutates no updater properties. It runs synchronously before
// the real `autoUpdater` API is invoked so the app userdata is already configured.
function applyQaUpdaterConfig(): QaUpdaterResult {
  if (!process.argv.includes(QA_UPDATE_FLAG)) return { applied: false };
  const profile = process.env.AGENT_NATIVE_QA_UPDATE_PROFILE ?? "";
  const qaParent = `${NodeOS.userInfo().homedir}/Applications/QA/update-${profile}`;
  const { app } = require("electron") as typeof import("electron");
  const fs = require("node:fs") as typeof import("node:fs");
  return configureQaUpdater({
    argv: process.argv,
    env: process.env,
    execPath: process.execPath,
    userHome: NodeOS.userInfo().homedir,
    fs,
    updater: autoUpdater as unknown as {
      updateConfigPath: unknown;
      autoRunAppAfterInstall: unknown;
    },
    isPackaged: app.isPackaged,
    userDataPath: app.getPath("userData"),
    qaConfigPath: `${qaParent}/.agent-native-desktop-proof/${profile}/app-update-qa.yml`,
    originalConfigPath: `${qaParent}/Agent-Native.app/Contents/Resources/app-update.yml`,
  });
}
interface DebUpdaterInternals {
  readonly installerPath: string | null;
  readonly downloadedUpdateHelper: { readonly downloadedFileInfo: unknown } | null;
  quitAndInstallCalled: boolean;
  readonly app: { relaunch: () => void };
  readonly _logger: {
    info: (message: string) => void;
    warn: (message: string) => void;
    error: (message: string) => void;
  };
  hasCommand: (cmd: string) => boolean;
  detectPackageManager: (pms: Array<string>) => string;
  runCommandWithSudoIfNeeded: (commandWithArgs: Array<string>) => string;
  spawnSyncLog: (cmd: string, args?: Array<string>, env?: object) => string;
  sanitizeEnvPath: (envPath: string) => string;
  doInstall: (options: { readonly isForceRunAfter: boolean }) => boolean;
}

// DebUpdater runs pkexec/sudo and dpkg through spawnSync, which freezes the main thread for the
// whole polkit prompt and install. This resolves the exact command it would run (sudo choice,
// quoting, PATH sanitizing) and runs it asynchronously instead.
const runWithSudoInBackground = (updater: DebUpdaterInternals, commandWithArgs: Array<string>) => {
  let resolved: { cmd: string; args: Array<string> } | undefined;
  updater.spawnSyncLog = function (cmd, args = [], env) {
    if (cmd === "command") return DebUpdater.prototype["spawnSyncLog"].call(this, cmd, args, env);
    resolved = { cmd, args };
    return "";
  };
  try {
    updater.runCommandWithSudoIfNeeded(commandWithArgs);
  } finally {
    delete (updater as Partial<DebUpdaterInternals>).spawnSyncLog;
  }
  const { cmd, args } = resolved!;
  updater._logger.info(`Executing: ${cmd} with args: ${args}`);
  return new Promise<void>((resolve, reject) => {
    const child = NodeChildProcess.spawn(cmd, args, {
      env: { ...process.env, PATH: updater.sanitizeEnvPath(process.env.PATH ?? "") },
      shell: true,
      stdio: ["ignore", "ignore", "pipe"],
    });
    let stderr = "";
    child.stderr?.on("data", (chunk) => {
      stderr += String(chunk);
    });
    child.once("error", reject);
    child.once("close", (status) => {
      if (status === 0) return resolve();
      updater._logger.error(stderr);
      reject(new Error(`Command ${cmd} exited with code ${status}`));
    });
  });
};

let debPackageInstalledKey: string | undefined;

const installDebPackageInBackground = async (updater: DebUpdaterInternals): Promise<boolean> => {
  if (updater.quitAndInstallCalled) return false;
  const installerPath = updater.installerPath;
  const fileInfo = updater.downloadedUpdateHelper?.downloadedFileInfo;
  if (installerPath === null || fileInfo == null) {
    throw new Error("No update filepath provided, can't quit and install");
  }
  const packageKey = `${installerPath}:${(fileInfo as { sha512?: string }).sha512 ?? ""}`;
  // If an earlier attempt installed this exact package and only deferred the restart, do not
  // invoke dpkg/apt again — proceed directly to the restart check.
  if (debPackageInstalledKey === packageKey) return true;
  if (!updater.hasCommand("dpkg") && !updater.hasCommand("apt")) {
    throw new Error("Neither dpkg nor apt command found. Cannot install .deb package.");
  }
  // Only the first command is recorded: the runner never throws, so upstream's fallback never runs.
  let install: Array<string> | undefined;
  DebUpdater.installWithCommandRunner(
    updater.detectPackageManager(["dpkg", "apt"]) as "dpkg" | "apt",
    installerPath,
    (commandWithArgs) => {
      install ??= commandWithArgs;
    },
    updater._logger,
  );
  updater.quitAndInstallCalled = true;
  try {
    await runWithSudoInBackground(updater, install!).catch((error) => {
      if (install![0] !== "dpkg") throw error;
      updater._logger.warn(String(error instanceof Error ? error.message : error));
      updater._logger.warn(
        "dpkg installation failed, trying to fix broken dependencies with apt-get",
      );
      return runWithSudoInBackground(updater, ["apt-get", "install", "-f", "-y"]);
    });
    debPackageInstalledKey = packageKey;
  } finally {
    updater.quitAndInstallCalled = false;
  }
  return true;
};

const finishDebQuitAndInstall = (
  updater: DebUpdaterInternals,
  isSilent: boolean,
  isForceRunAfter: boolean,
) => {
  // The package is installed; let electron-updater's own quitAndInstall relaunch and quit.
  updater.doInstall = function ({ isForceRunAfter }) {
    if (isForceRunAfter) this.app.relaunch();
    return true;
  };
  try {
    (updater as unknown as DebUpdater).quitAndInstall(isSilent, isForceRunAfter);
  } finally {
    delete (updater as Partial<DebUpdaterInternals>).doInstall;
  }
};

export type ElectronUpdaterFeedUrl = Parameters<AutoUpdater["setFeedURL"]>[0];

export class ElectronUpdaterCheckForUpdatesError extends Schema.TaggedError<ElectronUpdaterCheckForUpdatesError>()(
  "ElectronUpdaterCheckForUpdatesError",
  {
    channel: Schema.NullOr(Schema.String),
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    return `Electron updater failed to check for updates on channel ${this.channel ?? "default"}.`;
  }
}

export class ElectronUpdaterDownloadUpdateError extends Schema.TaggedError<ElectronUpdaterDownloadUpdateError>()(
  "ElectronUpdaterDownloadUpdateError",
  {
    channel: Schema.NullOr(Schema.String),
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    return `Electron updater failed to download the update on channel ${this.channel ?? "default"}.`;
  }
}

export class ElectronUpdaterQuitAndInstallError extends Schema.TaggedError<ElectronUpdaterQuitAndInstallError>()(
  "ElectronUpdaterQuitAndInstallError",
  {
    channel: Schema.NullOr(Schema.String),
    isSilent: Schema.Boolean,
    isForceRunAfter: Schema.Boolean,
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    return `Electron updater failed to quit and install the update on channel ${this.channel ?? "default"} (silent: ${this.isSilent}, force run after: ${this.isForceRunAfter}).`;
  }
}

export const ElectronUpdaterError = Schema.Union([
  ElectronUpdaterCheckForUpdatesError,
  ElectronUpdaterDownloadUpdateError,
  ElectronUpdaterQuitAndInstallError,
]);
export type ElectronUpdaterError = typeof ElectronUpdaterError.Type;

export class ElectronUpdater extends Context.Service<
  ElectronUpdater,
  {
    readonly setFeedURL: (options: ElectronUpdaterFeedUrl) => Effect.Effect<void>;
    readonly autoDownload: Effect.Effect<boolean>;
    readonly setAutoDownload: (value: boolean) => Effect.Effect<void>;
    readonly setAutoInstallOnAppQuit: (value: boolean) => Effect.Effect<void>;
    readonly setChannel: (channel: string) => Effect.Effect<void>;
    readonly setAllowPrerelease: (value: boolean) => Effect.Effect<void>;
    readonly allowDowngrade: Effect.Effect<boolean>;
    readonly setAllowDowngrade: (value: boolean) => Effect.Effect<void>;
    readonly setFullChangelog: (value: boolean) => Effect.Effect<void>;
    readonly setDisableDifferentialDownload: (value: boolean) => Effect.Effect<void>;
    readonly checkForUpdates: (
      manualInstall: boolean,
    ) => Effect.Effect<void, ElectronUpdaterCheckForUpdatesError>;
    readonly downloadUpdate: Effect.Effect<void, ElectronUpdaterDownloadUpdateError>;
    readonly readyForAutomaticInstall: (platform: NodeJS.Platform) => Effect.Effect<boolean>;
    readonly prepareInstall: Effect.Effect<void, ElectronUpdaterQuitAndInstallError>;
    readonly quitAndInstall: (options: {
      readonly isSilent: boolean;
      readonly isForceRunAfter: boolean;
      readonly canProceed?: Effect.Effect<boolean>;
      readonly onDeferred?: (phase: "before-handoff" | "fallback") => Effect.Effect<void>;
    }) => Effect.Effect<void, ElectronUpdaterQuitAndInstallError, Scope.Scope>;
    readonly on: <Args extends ReadonlyArray<unknown>>(
      eventName: string,
      listener: (...args: Args) => void,
    ) => Effect.Effect<void, never, Scope.Scope>;
  }
>()("@t3tools/desktop/electron/ElectronUpdater") {}

const prepareInstall = (() => {
  type Preparation = Deferred.Deferred<void, ElectronUpdaterQuitAndInstallError>;
  let current: Preparation | undefined;
  let inFlight: Preparation | undefined;
  const failure = (cause: unknown) =>
    new ElectronUpdaterQuitAndInstallError({
      channel: autoUpdater.channel,
      isSilent: true,
      isForceRunAfter: true,
      cause,
    });

  const start = () => {
    const native = Electron.autoUpdater;
    const staged = Deferred.makeUnsafe<void, ElectronUpdaterQuitAndInstallError>();
    current = staged;
    inFlight = staged;
    const invalidate = () => {
      current = undefined;
    };
    const cleanup = () => {
      inFlight = undefined;
      native.removeListener("update-downloaded", ready);
      native.removeListener("update-not-available", unavailable);
      native.removeListener("error", fail);
    };
    const ready = () => {
      cleanup();
      Deferred.doneUnsafe(staged, Effect.void);
    };
    const fail = (cause: unknown) => {
      cleanup();
      autoUpdater.removeListener("update-downloaded", invalidate);
      invalidate();
      Deferred.doneUnsafe(staged, Effect.fail(failure(cause)));
    };
    const unavailable = () => fail(new Error("The downloaded macOS update is unavailable."));
    // MacUpdater closes its loopback feed on quitAndInstall. Reuse success until a new ZIP arrives.
    autoUpdater.once("update-downloaded", invalidate);
    native.once("update-downloaded", ready);
    native.once("update-not-available", unavailable);
    native.once("error", fail);
    try {
      native.checkForUpdates();
    } catch (cause) {
      fail(cause);
    }
    return staged;
  };

  // Timing out a caller cannot cancel Squirrel. Even a replacement ZIP must wait its turn.
  return Effect.fn("ElectronUpdater.prepareInstall")(
    function* () {
      if (!(autoUpdater instanceof MacUpdater)) return;
      if (!current && inFlight) yield* Deferred.await(inFlight).pipe(Effect.ignore);
      yield* Deferred.await(current ?? start());
    },
    Effect.timeoutOrElse({
      duration: "45 seconds",
      orElse: () => Effect.fail(failure(new Error("Timed out preparing the macOS update."))),
    }),
  );
})();

/** @public */
export const make = ElectronUpdater.of({
  setFeedURL: Effect.fn("ElectronUpdater.setFeedURL")(function (options) {
    return Effect.suspend(() => {
      autoUpdater.setFeedURL(options);
      return Effect.void;
    });
  }),
  autoDownload: Effect.sync(() => autoUpdater.autoDownload),
  setAutoDownload: Effect.fn("ElectronUpdater.setAutoDownload")(function (value) {
    return Effect.suspend(() => {
      autoUpdater.autoDownload = value;
      return Effect.void;
    });
  }),
  setAutoInstallOnAppQuit: Effect.fn("ElectronUpdater.setAutoInstallOnAppQuit")(function (value) {
    return Effect.suspend(() => {
      autoUpdater.autoInstallOnAppQuit = value;
      return Effect.void;
    });
  }),
  setChannel: Effect.fn("ElectronUpdater.setChannel")(function (channel) {
    return Effect.suspend(() => {
      autoUpdater.channel = channel;
      return Effect.void;
    });
  }),
  setAllowPrerelease: Effect.fn("ElectronUpdater.setAllowPrerelease")(function (value) {
    return Effect.suspend(() => {
      autoUpdater.allowPrerelease = value;
      return Effect.void;
    });
  }),
  allowDowngrade: Effect.sync(() => autoUpdater.allowDowngrade),
  setAllowDowngrade: Effect.fn("ElectronUpdater.setAllowDowngrade")(function (value) {
    return Effect.suspend(() => {
      autoUpdater.allowDowngrade = value;
      return Effect.void;
    });
  }),
  setFullChangelog: Effect.fn("ElectronUpdater.setFullChangelog")(function (value) {
    return Effect.suspend(() => {
      autoUpdater.fullChangelog = value;
      return Effect.void;
    });
  }),
  setDisableDifferentialDownload: Effect.fn("ElectronUpdater.setDisableDifferentialDownload")(
    function (value) {
      return Effect.suspend(() => {
        autoUpdater.disableDifferentialDownload = value;
        return Effect.void;
      });
    },
  ),
  checkForUpdates: Effect.fn("ElectronUpdater.checkForUpdates")(function (manualInstall) {
    const channel = autoUpdater.channel;
    return Effect.tryPromise({
      try: () => {
        applyQaUpdaterConfig();
        if (!manualInstall || !(autoUpdater instanceof AppImageUpdater))
          return autoUpdater.checkForUpdates();
        // AppImageUpdater skips even metadata without APPIMAGE. The activation check is
        // synchronous. Packaged apps still read resources/app-update.yml.
        const previous = autoUpdater.forceDevUpdateConfig;
        try {
          autoUpdater.forceDevUpdateConfig = true;
          return autoUpdater.checkForUpdates();
        } finally {
          autoUpdater.forceDevUpdateConfig = previous;
        }
      },
      catch: (cause) => new ElectronUpdaterCheckForUpdatesError({ channel, cause }),
    }).pipe(Effect.asVoid);
  }),
  downloadUpdate: Effect.suspend(() => {
    const channel = autoUpdater.channel;
    return Effect.tryPromise({
      try: () => {
        applyQaUpdaterConfig();
        return autoUpdater.downloadUpdate();
      },
      catch: (cause) => new ElectronUpdaterDownloadUpdateError({ channel, cause }),
    }).pipe(Effect.asVoid);
  }),
  // Squirrel can finish staging after the download event. An automatic install must not
  // queue a future quit that will run without checking for new work.
  readyForAutomaticInstall: Effect.fn("ElectronUpdater.readyForAutomaticInstall")(
    (platform: NodeJS.Platform) => Effect.sync(() => !pendingMacInstall(platform)),
  ),
  prepareInstall: prepareInstall(),
  quitAndInstall: Effect.fn("ElectronUpdater.quitAndInstall")(function* ({
    isSilent,
    isForceRunAfter,
    canProceed,
    onDeferred,
  }) {
    const platform = yield* HostProcess.Platform;
    const channel = autoUpdater.channel;
    yield* Effect.promise(drainT3Writes);
    if (canProceed && !(yield* canProceed)) {
      if (onDeferred) yield* onDeferred("before-handoff");
      return;
    }
    const { marked, pending, debInstalled } = yield* Effect.tryPromise({
      try: async () => {
        const applied = applyQaUpdaterConfig();
        // An isolated install may be relaunched by the platform installer, so it first marks its
        // own bundle. Only a written marker allows the install to run through the updater's
        // install branch and through the platform fallback.
        const marked = applied.applied ? writeQaRelaunchMarker(process.execPath) : true;
        if (applied.applied && marked) autoUpdater.autoRunAppAfterInstall = true;
        if (autoUpdater instanceof AppImageUpdater)
          relaunchWithoutInheritedDescriptors(autoUpdater);
        const pending = marked ? pendingMacInstall(platform) : undefined;
        let debInstalled = false;
        if (!pending) {
          if (autoUpdater instanceof DebUpdater) {
            debInstalled = await installDebPackageInBackground(
              autoUpdater as unknown as DebUpdaterInternals,
            );
          } else {
            autoUpdater.quitAndInstall(isSilent, isForceRunAfter);
          }
        }
        return { marked, pending, debInstalled };
      },
      catch: (cause) =>
        new ElectronUpdaterQuitAndInstallError({
          channel,
          isSilent,
          isForceRunAfter,
          cause,
        }),
    });
    if (debInstalled) {
      if (canProceed && !(yield* canProceed)) {
        if (onDeferred) yield* onDeferred("before-handoff");
        return;
      }
      yield* Effect.try({
        try: () =>
          finishDebQuitAndInstall(
            autoUpdater as unknown as DebUpdaterInternals,
            isSilent,
            isForceRunAfter,
          ),
        catch: (cause) =>
          new ElectronUpdaterQuitAndInstallError({
            channel,
            isSilent,
            isForceRunAfter,
            cause,
          }),
      });
    }
    if (marked)
      yield* schedulePlatformInstallFallback({
        platform,
        pending,
        ...(canProceed ? { canProceed } : {}),
        ...(onDeferred ? { onDeferred: onDeferred("fallback") } : {}),
      });
  }),
  on: Effect.fn("ElectronUpdater.on")(function (eventName, listener) {
    const eventTarget = autoUpdater as unknown as {
      on: (eventName: string, listener: (...args: Array<unknown>) => void) => void;
      removeListener: (eventName: string, listener: (...args: Array<unknown>) => void) => void;
    };
    const untypedListener = listener as unknown as (...args: Array<unknown>) => void;
    return Effect.acquireRelease(
      Effect.sync(() => {
        eventTarget.on(eventName, untypedListener);
      }),
      () =>
        Effect.sync(() => {
          eventTarget.removeListener(eventName, untypedListener);
        }),
    ).pipe(Effect.asVoid);
  }),
});

export const layer = Layer.effect(
  ElectronUpdater,
  Effect.gen(function* () {
    const platform = yield* HostProcess.Platform;
    const arch = yield* HostProcess.Architecture;
    if (platform === "darwin") yield* trackSquirrelRestaging;
    if (platform !== "darwin" || arch !== "x64" || Electron.app.runningUnderARM64Translation) {
      return make;
    }

    // MacUpdater filters by architecture only after announcing the update. An ARM-only
    // release should leave Intel Macs waiting for the next compatible ZIP.
    const supported = autoUpdater.isUpdateSupported;
    autoUpdater.isUpdateSupported = (info) => {
      const urls = info.files?.length ? info.files.map((file) => file.url) : [info.path];
      const zips = urls.filter((url) => /^[^?#]*\.zip(?:[?#]|$)/iu.test(url));
      if (zips.length > 0 && zips.every((url) => url.includes("arm64"))) return false;
      return supported(info);
    };
    yield* Effect.addFinalizer(() =>
      Effect.sync(() => {
        autoUpdater.isUpdateSupported = supported;
      }),
    );
    return make;
  }),
);
