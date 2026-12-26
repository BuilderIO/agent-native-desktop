// oxlint-disable effecttsgo/node-builtin-import -- Effect has no incremental digest.
import * as NodeCrypto from "node:crypto";

import { ProviderDriverKind } from "@t3tools/contracts/providerInstance";
import { type ProviderInstallState } from "@t3tools/contracts/providerSetup";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { resolveCommandPath, resolveSpawnCommand } from "@t3tools/shared/shell";
import * as Cause from "effect/Cause";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import * as ServerConfig from "../config.ts";

const DRIVER = ProviderDriverKind.make("claudeAgent");
const DEFAULT_RELEASE_BASE_URL = "https://downloads.claude.ai/claude-code-releases";
const MAX_BINARY_BYTES = 1024 * 1024 * 1024;
const Version = Schema.String.check(Schema.isPattern(/^\d+\.\d+\.\d+(?:-[a-zA-Z0-9.-]+)?$/u));
const Sha256 = Schema.String.check(Schema.isPattern(/^[a-f0-9]{64}$/u));
const PlatformEntry = Schema.Struct({
  binary: Schema.Literals(["claude", "claude.exe"]),
  checksum: Sha256,
  size: Schema.Int.check(Schema.isGreaterThan(0)),
});
const ReleaseManifest = Schema.Struct({
  version: Version,
  platforms: Schema.Record(Schema.String, PlatformEntry),
});
const ActiveRelease = Schema.Struct({ version: Version });
const InstalledRelease = Schema.Struct({
  version: Version,
  platform: Schema.String,
  binary: Schema.Literals(["claude", "claude.exe"]),
  sha256: Sha256,
});

const decodeVersion = Schema.decodeUnknownEffect(Version);
const decodeManifest = Schema.decodeUnknownEffect(ReleaseManifest);
const encodeRecord = Schema.encodeEffect(Schema.fromJsonString(InstalledRelease));
const encodeActive = Schema.encodeEffect(Schema.fromJsonString(ActiveRelease));

export class ClaudeInstallationError extends Schema.TaggedError<ClaudeInstallationError>()(
  "ClaudeInstallationError",
  {
    operation: Schema.String,
    detail: Schema.String,
    cause: Schema.optional(Schema.Defect()),
  },
) {
  override get message() {
    return this.detail;
  }
}

const isInstallationError = Schema.is(ClaudeInstallationError);
const installationError = (operation: string, detail: string, cause?: unknown) =>
  new ClaudeInstallationError({ operation, detail, ...(cause === undefined ? {} : { cause }) });
const wrapFailure = (operation: string, detail: string) => (cause: unknown) =>
  isInstallationError(cause) ? cause : installationError(operation, detail, cause);

export interface ClaudeExecutable {
  readonly executablePath: string;
  readonly source: "managed" | "local";
  readonly version: string | null;
}

export interface ClaudeInstallationService {
  readonly managedDirectory: string;
  readonly resolve: () => Effect.Effect<ClaudeExecutable, ClaudeInstallationError>;
  readonly resolveBinaryPath: (
    configuredBinaryPath: string,
    env: NodeJS.ProcessEnv,
  ) => Effect.Effect<string>;
  readonly start: Effect.Effect<ProviderInstallState, ClaudeInstallationError>;
  readonly cancel: (
    operationId: string,
  ) => Effect.Effect<ProviderInstallState, ClaudeInstallationError>;
  readonly state: Effect.Effect<ProviderInstallState>;
  readonly changes: Stream.Stream<ProviderInstallState>;
  readonly checkForUpdate: Effect.Effect<void>;
  readonly remove: (
    protectedBinaryPaths?: ReadonlyArray<string>,
  ) => Effect.Effect<void, ClaudeInstallationError>;
}

export class ClaudeInstallation extends Context.Service<
  ClaudeInstallation,
  ClaudeInstallationService
>()("t3/provider/ClaudeInstallation") {
  static readonly layer = Layer.effect(
    ClaudeInstallation,
    Effect.gen(function* () {
      const config = yield* ServerConfig.ServerConfig;
      return yield* makeClaudeInstallation({ baseDir: config.baseDir });
    }),
  );
}

export interface ClaudeInstallationOptions {
  readonly baseDir: string;
  readonly releaseBaseUrl?: string;
  readonly isMusl?: boolean;
  readonly validate?: (
    executablePath: string,
    expectedVersion: string,
  ) => Effect.Effect<void, ClaudeInstallationError, Scope.Scope>;
}

const isRunning = (state: ProviderInstallState) =>
  ["downloading", "extracting", "verifying"].includes(state.phase);

export function resolveClaudePlatformKey(
  platform: NodeJS.Platform,
  arch: string,
  isMusl = false,
): string | null {
  const normalizedArch = arch === "arm64" ? "arm64" : arch === "x64" ? "x64" : null;
  if (normalizedArch === null) return null;
  if (platform === "darwin") return `darwin-${normalizedArch}`;
  if (platform === "win32") return `win32-${normalizedArch}`;
  if (platform === "linux") return `linux-${normalizedArch}${isMusl ? "-musl" : ""}`;
  return null;
}

export const makeClaudeInstallation = Effect.fn("makeClaudeInstallation")(function* (
  options: ClaudeInstallationOptions,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const random = yield* SecureRandom.SecureRandom;
  const http = yield* HttpClient.HttpClient;
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const serviceScope = yield* Effect.scope;
  const platform = yield* HostProcess.Platform;
  const environment = yield* HostProcess.Environment;
  const arch = yield* HostProcess.Architecture;

  const releaseBaseUrl = (options.releaseBaseUrl ?? DEFAULT_RELEASE_BASE_URL).replace(/\/+$/u, "");
  const managedDirectory = path.join(options.baseDir, "tools", "claude");
  const activePath = path.join(managedDirectory, "active.json");
  const gate = yield* Semaphore.make(1);
  let running: { readonly operationId: string; readonly fiber: Fiber.Fiber<void> } | undefined;

  const detectMusl = Effect.fn("ClaudeInstallation.detectMusl")(function* () {
    if (options.isMusl !== undefined) return options.isMusl;
    if (platform !== "linux") return false;
    const x64Musl = yield* fs
      .exists("/lib/libc.musl-x86_64.so.1")
      .pipe(Effect.orElseSucceed(() => false));
    if (x64Musl) return true;
    return yield* fs.exists("/lib/libc.musl-aarch64.so.1").pipe(Effect.orElseSucceed(() => false));
  });

  const state = yield* SubscriptionRef.make<ProviderInstallState>({
    driver: DRIVER,
    operationId: null,
    phase: "idle",
    downloadedBytes: 0,
    totalBytes: null,
    version: null,
    installedVersion: null,
    executablePath: null,
    canRemove: false,
    message: null,
  });

  const readRecord = Effect.fn("ClaudeInstallation.readRecord")(function* <A>(
    file: string,
    schema: Schema.Codec<A>,
  ) {
    const info = yield* fs.stat(file);
    if (info.type !== "File" || Number(info.size) > 8192) {
      return yield* installationError(
        "resolve",
        "The managed Claude installation record is invalid. Reinstall Claude.",
      );
    }
    return yield* Schema.decodeEffect(Schema.fromJsonString(schema))(
      yield* fs.readFileString(file),
    );
  });

  const runVersionProbe = Effect.fn("ClaudeInstallation.runVersionProbe")(function* (
    executablePath: string,
  ) {
    const spawnCommand = yield* resolveSpawnCommand(executablePath, ["--version"], {
      env: environment,
    }).pipe(
      Effect.provideService(HostProcess.Platform, platform),
      Effect.provideService(FileSystem.FileSystem, fs),
      Effect.provideService(Path.Path, path),
    );
    const command = ChildProcess.make(spawnCommand.command, spawnCommand.args, {
      env: environment,
      shell: spawnCommand.shell,
      stderr: "pipe",
      stdout: "pipe",
    });
    const output = yield* Effect.scoped(
      spawner.spawn(command).pipe(
        Effect.flatMap((handle) =>
          Effect.all({
            code: handle.exitCode,
            stdout: Stream.mkString(Stream.decodeText(handle.stdout)),
          }),
        ),
      ),
    );
    if (output.code !== 0) {
      return yield* installationError(
        "verify",
        "The downloaded Claude executable could not start.",
      );
    }
    return output.stdout.trim();
  });

  const completedRelease = Effect.fn("ClaudeInstallation.completedRelease")(function* (
    version: string,
  ) {
    yield* decodeVersion(version);
    const directory = path.join(managedDirectory, version);
    const record = yield* readRecord(
      path.join(directory, ".install-complete.json"),
      InstalledRelease,
    );
    if (record.version !== version) {
      return yield* installationError(
        "resolve",
        "The managed Claude installation record has the wrong version.",
      );
    }
    const executablePath = path.join(directory, record.binary);
    const info = yield* fs.stat(executablePath);
    if (
      info.type !== "File" ||
      Number(info.size) === 0 ||
      (platform !== "win32" && (info.mode & 0o111) === 0)
    ) {
      return yield* installationError(
        "verify",
        "The managed Claude installation is incomplete. Reinstall Claude.",
      );
    }
    return {
      executablePath,
      source: "managed" as const,
      version,
    } satisfies ClaudeExecutable;
  });

  const resolveManaged = Effect.fn("ClaudeInstallation.resolveManaged")(function* () {
    const active = yield* readRecord(activePath, ActiveRelease).pipe(
      Effect.mapError(
        wrapFailure("resolve", "Claude is not installed yet. Install Claude to continue."),
      ),
    );
    return yield* completedRelease(active.version).pipe(
      Effect.mapError(
        wrapFailure("resolve", "The managed Claude installation is missing or damaged."),
      ),
    );
  });

  const resolveLocal = Effect.fn("ClaudeInstallation.resolveLocal")(function* (
    env?: NodeJS.ProcessEnv,
  ) {
    return yield* Effect.gen(function* () {
      const executablePath = yield* resolveCommandPath("claude", { env: env ?? environment }).pipe(
        Effect.provideService(HostProcess.Platform, platform),
        Effect.provideService(FileSystem.FileSystem, fs),
        Effect.provideService(Path.Path, path),
      );
      if (executablePath === null) return null;
      const realExecutablePath = yield* fs
        .realPath(executablePath)
        .pipe(Effect.orElseSucceed(() => executablePath));
      const realManaged = yield* fs.realPath(managedDirectory).pipe(Effect.option);
      if (
        realExecutablePath.startsWith(
          `${Option.getOrElse(realManaged, () => managedDirectory)}${path.sep}`,
        )
      ) {
        return null;
      }
      return {
        executablePath,
        source: "local" as const,
        version: null,
      } satisfies ClaudeExecutable;
    }).pipe(Effect.orElseSucceed(() => null));
  });

  const resolve = Effect.fn("ClaudeInstallation.resolve")(function* () {
    const local = yield* resolveLocal();
    return local ?? (yield* resolveManaged());
  });

  const resolveBinaryPath = Effect.fn("ClaudeInstallation.resolveBinaryPath")(function* (
    configuredBinaryPath: string,
    env: NodeJS.ProcessEnv,
  ) {
    const trimmed = configuredBinaryPath.trim();
    if (trimmed.length > 0 && trimmed !== "claude") {
      return trimmed;
    }
    const local = yield* resolveLocal(env);
    if (local !== null) return "claude";
    const managed = yield* resolveManaged().pipe(Effect.option);
    return Option.isSome(managed) ? managed.value.executablePath : "claude";
  });

  const validate =
    options.validate ??
    Effect.fn("ClaudeInstallation.validate")(
      function* (executablePath: string, _expectedVersion: string) {
        yield* runVersionProbe(executablePath);
      },
      Effect.mapError(wrapFailure("verify", "The downloaded Claude runtime could not start.")),
    );

  const pruneInactiveReleases = Effect.gen(function* () {
    const active = yield* readRecord(activePath, ActiveRelease);
    for (const entry of yield* fs.readDirectory(managedDirectory)) {
      if (
        entry === active.version ||
        Option.isNone(yield* decodeVersion(entry).pipe(Effect.option))
      ) {
        continue;
      }
      yield* fs
        .remove(path.join(managedDirectory, entry), { recursive: true, force: true })
        .pipe(Effect.ignore);
    }
  }).pipe(gate.withPermitsIfAvailable(1), Effect.ignore);

  const fetchRelease = Effect.fn("ClaudeInstallation.fetchRelease")(function* () {
    const isMusl = yield* detectMusl();
    const platformKey = resolveClaudePlatformKey(platform, arch, isMusl);
    if (platformKey === null) {
      return yield* installationError(
        "download",
        `Automatic Claude installation is not supported on ${platform} (${arch}).`,
      );
    }
    const versionText = yield* http.execute(HttpClientRequest.get(`${releaseBaseUrl}/latest`)).pipe(
      Effect.flatMap(HttpClientResponse.filterStatusOk),
      Effect.flatMap((response) => response.text),
      Effect.timeout("20 seconds"),
      Effect.mapError(
        wrapFailure(
          "download",
          "Could not reach Claude downloads. Check your internet connection and try again.",
        ),
      ),
    );
    const version = yield* decodeVersion(versionText.trim()).pipe(
      Effect.mapError(wrapFailure("download", "Could not read the latest Claude version.")),
    );
    const manifestJson = yield* http
      .execute(HttpClientRequest.get(`${releaseBaseUrl}/${version}/manifest.json`))
      .pipe(
        Effect.flatMap(HttpClientResponse.filterStatusOk),
        Effect.flatMap((response) => response.json),
        Effect.timeout("20 seconds"),
        Effect.mapError(
          wrapFailure(
            "download",
            "Could not fetch Claude release metadata. Check your connection and try again.",
          ),
        ),
      );
    const manifest = yield* decodeManifest(manifestJson).pipe(
      Effect.mapError(wrapFailure("download", "Could not parse the Claude release manifest.")),
    );
    const entry = manifest.platforms[platformKey];
    if (entry === undefined) {
      return yield* installationError(
        "download",
        `Automatic Claude installation is not available for ${platformKey}.`,
      );
    }
    return {
      version: manifest.version,
      platformKey,
      binary: entry.binary,
      checksum: entry.checksum,
      size: entry.size,
      url: `${releaseBaseUrl}/${manifest.version}/${platformKey}/${entry.binary}`,
    };
  });

  const install = Effect.fn("ClaudeInstallation.install")(function* () {
    const release = yield* fetchRelease();
    yield* fs.makeDirectory(managedDirectory, { recursive: true });
    yield* SubscriptionRef.update(state, (current) => ({
      ...current,
      version: release.version,
      totalBytes: release.size,
      canRemove: true,
    }));

    const destination = path.join(managedDirectory, release.version);
    const activate = Effect.fn("ClaudeInstallation.activate")(
      function* () {
        const executable = yield* completedRelease(release.version);
        const temporary = yield* fs.makeTempDirectoryScoped({
          directory: managedDirectory,
          prefix: ".active-",
        });
        const pointer = path.join(temporary, "active.json");
        yield* fs.writeFileString(pointer, yield* encodeActive({ version: release.version }), {
          mode: 0o600,
          flag: "wx",
        });
        yield* fs.rename(pointer, activePath);
        yield* pruneInactiveReleases;
        yield* SubscriptionRef.update(
          state,
          (current) =>
            ({
              ...current,
              phase: "succeeded",
              source: "managed",
              installedVersion: release.version,
              executablePath: executable.executablePath,
              downloadedBytes: release.size,
              totalBytes: release.size,
              message: null,
            }) satisfies ProviderInstallState,
        );
      },
      Effect.scoped,
      Effect.uninterruptible,
    );

    if (yield* fs.exists(destination)) {
      const existing = yield* completedRelease(release.version).pipe(Effect.option);
      if (Option.isSome(existing)) {
        yield* SubscriptionRef.update(state, (current) => ({
          ...current,
          phase: "verifying" as const,
        }));
        yield* validate(existing.value.executablePath, release.version).pipe(
          Effect.scoped,
          Effect.timeoutOrElse({
            duration: "60 seconds",
            orElse: () =>
              Effect.fail(installationError("verify", "Claude verification timed out. Try again.")),
          }),
        );
        yield* activate();
        return;
      }
      yield* fs.remove(destination, { recursive: true, force: true }).pipe(Effect.ignore);
    }

    const staging = yield* fs.makeTempDirectoryScoped({
      directory: managedDirectory,
      prefix: ".install-",
    });
    const stagedBinaryPath = path.join(staging, release.binary);
    const hash = NodeCrypto.createHash("sha256");
    let downloadedBytes = 0;
    let lastProgressAt = yield* Clock.currentTimeMillis;

    const response = yield* http
      .execute(HttpClientRequest.get(release.url))
      .pipe(
        Effect.flatMap(HttpClientResponse.filterStatusOk),
        Effect.mapError(
          wrapFailure(
            "download",
            "Could not download Claude. Check your internet connection and try again.",
          ),
        ),
      );
    yield* response.stream.pipe(
      Stream.tap((chunk) =>
        Effect.gen(function* () {
          downloadedBytes += chunk.byteLength;
          if (downloadedBytes > Math.max(release.size, MAX_BINARY_BYTES)) {
            return yield* installationError(
              "download",
              "The Claude download exceeded the expected size.",
            );
          }
          hash.update(chunk);
          const now = yield* Clock.currentTimeMillis;
          if (now - lastProgressAt >= 200 || downloadedBytes === release.size) {
            lastProgressAt = now;
            yield* SubscriptionRef.update(state, (current) => ({
              ...current,
              downloadedBytes,
            }));
          }
        }),
      ),
      Stream.run(fs.sink(stagedBinaryPath, { flag: "wx", mode: 0o700 })),
      Effect.timeout("45 minutes"),
      Effect.catchTags({
        TimeoutError: (cause) =>
          installationError("download", "The Claude download timed out. Try again.", cause),
      }),
    );

    yield* SubscriptionRef.update(state, (current) => ({
      ...current,
      phase: "verifying" as const,
      downloadedBytes,
    }));

    if (downloadedBytes !== release.size || hash.digest("hex") !== release.checksum) {
      return yield* installationError(
        "verify",
        "The Claude download failed its integrity check. Try again.",
      );
    }

    if (platform !== "win32") {
      yield* fs.chmod(stagedBinaryPath, 0o755);
    }

    yield* validate(stagedBinaryPath, release.version).pipe(
      Effect.scoped,
      Effect.timeoutOrElse({
        duration: "60 seconds",
        orElse: () =>
          Effect.fail(installationError("verify", "Claude verification timed out. Try again.")),
      }),
    );

    yield* fs.writeFileString(
      path.join(staging, ".install-complete.json"),
      yield* encodeRecord({
        version: release.version,
        platform: release.platformKey,
        binary: release.binary,
        sha256: release.checksum,
      }),
      { mode: 0o600, flag: "wx" },
    );
    yield* fs.rename(staging, destination);
    yield* activate();
  }, Effect.scoped);

  // Hydrate initial installed state on startup (local or already-downloaded managed copy).
  const initialLocal = yield* resolveLocal();
  if (initialLocal !== null) {
    yield* SubscriptionRef.update(state, (current) => ({
      ...current,
      source: "local" as const,
      installedVersion: initialLocal.version ?? "local",
      executablePath: initialLocal.executablePath,
    }));
  } else {
    const initialManaged = yield* resolveManaged().pipe(Effect.option);
    if (Option.isSome(initialManaged)) {
      yield* SubscriptionRef.update(state, (current) => ({
        ...current,
        source: "managed" as const,
        installedVersion: initialManaged.value.version,
        executablePath: initialManaged.value.executablePath,
        canRemove: true,
      }));
    }
  }

  const start: Effect.Effect<ProviderInstallState, ClaudeInstallationError> = gate.withPermits(1)(
    Effect.gen(function* () {
      const current = yield* SubscriptionRef.get(state);
      if (isRunning(current)) return current;

      const local = yield* resolveLocal();
      if (local !== null) {
        const next: ProviderInstallState = {
          ...current,
          operationId: null,
          phase: "succeeded",
          source: "local",
          installedVersion: local.version ?? "local",
          executablePath: local.executablePath,
          downloadedBytes: 0,
          totalBytes: null,
          message: null,
        };
        yield* SubscriptionRef.set(state, next);
        return next;
      }

      const operationId = `claude-install-${yield* random.uuidV4()}`;
      const starting: ProviderInstallState = {
        ...current,
        operationId,
        phase: "downloading",
        downloadedBytes: 0,
        message: null,
      };
      yield* SubscriptionRef.set(state, starting);

      const fiber = yield* install().pipe(
        Effect.onExit((exit) =>
          Effect.gen(function* () {
            if (running?.operationId === operationId) {
              running = undefined;
            }
            if (Exit.isSuccess(exit)) return;
            if (Cause.hasInterruptsOnly(exit.cause)) {
              yield* SubscriptionRef.update(state, (prev): ProviderInstallState =>
                prev.operationId === operationId
                  ? { ...prev, phase: "cancelled", message: "Installation cancelled." }
                  : prev,
              );
              return;
            }
            const failure = Cause.squash(exit.cause);
            const detail = isInstallationError(failure)
              ? failure.detail
              : failure instanceof Error
                ? failure.message
                : "Could not install Claude. Try again.";
            yield* SubscriptionRef.update(state, (prev): ProviderInstallState =>
              prev.operationId === operationId
                ? { ...prev, phase: "failed", message: detail }
                : prev,
            );
          }),
        ),
        Effect.ignore,
        Effect.forkIn(serviceScope),
      );
      running = { operationId, fiber };
      return starting;
    }),
  );

  const cancel = Effect.fn("ClaudeInstallation.cancel")(function* (operationId: string) {
    const active = running;
    if (active && active.operationId === operationId) {
      running = undefined;
      yield* Fiber.interrupt(active.fiber);
      yield* SubscriptionRef.update(state, (prev): ProviderInstallState =>
        prev.operationId === operationId
          ? { ...prev, phase: "cancelled", message: "Installation cancelled." }
          : prev,
      );
    }
    return yield* SubscriptionRef.get(state);
  });

  const remove = Effect.fn("ClaudeInstallation.remove")(function* (
    protectedBinaryPaths?: ReadonlyArray<string>,
  ) {
    const active = running;
    if (active) {
      running = undefined;
      yield* Fiber.interrupt(active.fiber);
    }
    const protectedSet = new Set(protectedBinaryPaths ?? []);
    const managed = yield* resolveManaged().pipe(Effect.option);
    if (Option.isSome(managed) && protectedSet.has(managed.value.executablePath)) {
      return yield* installationError(
        "remove",
        "Another Claude instance uses this managed executable.",
      );
    }
    yield* fs
      .remove(managedDirectory, { recursive: true, force: true })
      .pipe(
        Effect.mapError(wrapFailure("remove", "Could not remove the managed Claude installation.")),
      );
    yield* SubscriptionRef.update(state, (prev): ProviderInstallState => ({
      ...prev,
      operationId: null,
      phase: "idle",
      source: null,
      installedVersion: null,
      executablePath: null,
      downloadedBytes: 0,
      canRemove: false,
      message: null,
    }));
  });

  return {
    managedDirectory,
    resolve,
    resolveBinaryPath,
    start,
    cancel,
    state: SubscriptionRef.get(state),
    changes: SubscriptionRef.changes(state),
    checkForUpdate: Effect.void,
    remove,
  } satisfies ClaudeInstallationService;
});
