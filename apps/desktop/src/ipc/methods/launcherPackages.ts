import type { DesktopHandoffErrorReason, PhoneDispatch, PhoneAppChat } from "@t3tools/contracts";
import { LAUNCHER_PHONE_EDIT_CHANNEL } from "../channels.ts";
// oxlint-disable effecttsgo/node-builtin-import -- Locates the state directory beside the launcher cache.
import { jspaintRelease, jspaintSource } from "@agent-native/shell/jspaintSource";
import * as NodePath from "node:path";
import { readPosthogClientIds } from "../../electron/PosthogShell.ts";
import { createPosthogAuth } from "../../electron/PosthogAuth.ts";
import { createPosthogHost } from "../../electron/PosthogHost.ts";
import {
  POSTHOG_MCP_DISCOVERY_FILE,
  startPosthogMcpProxy,
} from "../../electron/PosthogMcpProxy.ts";
import { posthogRequestGate } from "../../electron/PosthogRequestGate.ts";
import { createPosthogSecretStore } from "../../electron/PosthogSecretStore.ts";
import * as ElectronSafeStorage from "../../electron/ElectronSafeStorage.ts";
import * as ElectronShell from "../../electron/ElectronShell.ts";
import type { CommunityTransport } from "../../electron/CommunityApps.ts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { artcraftCatalog } from "@agent-native/shell/artcraftCatalog";
import { skylineRelease, skylineSource } from "@agent-native/shell/skylineSource";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import {
  createLauncherPackages,
  type LauncherRequest,
  type LauncherPackageHooks,
} from "../../electron/LauncherPackages.ts";
import type { AppViewCaptureSources } from "../../electron/AppViewCapture.ts";
import * as DesktopBackendPool from "../../backend/DesktopBackendPool.ts";
import * as DesktopEnvironment from "../../app/DesktopEnvironment.ts";
import * as DesktopLocalEnvironmentAuth from "../../backend/DesktopLocalEnvironmentAuth.ts";
import * as DesktopWebLinks from "../../app/DesktopWebLinks.ts";
import { createPhotoCutout, photoCutoutExecutable } from "../../electron/PhotoCutout.ts";
import * as ElectronWindow from "../../electron/ElectronWindow.ts";
import { holdBackgroundThrottlingOff } from "../../window/backgroundThrottling.ts";
import * as PreviewManager from "../../preview/Manager.ts";
import * as DesktopIpc from "../DesktopIpc.ts";
import * as Channels from "../channels.ts";
import {
  cancelEditionSwitch,
  editionNotice,
  editionScope,
  figcraftSaved,
  holdEdition,
  switchEdition,
} from "../../electron/EditionFrames.ts";

class LauncherPackageError extends Schema.TaggedError<LauncherPackageError>()(
  "LauncherPackageError",
  { message: Schema.String },
) {}

const expectedCanvasIds: Readonly<Record<string, string>> = {
  figcraft: "figcraft_canvas",
  photocraft: "photocraft_canvas",
};

export interface DesktopLauncherHandoffRuntime {
  readonly packages: {
    readonly servedEditor?: (
      id: string,
    ) =>
      | { readonly editionId: string; readonly generation: number; readonly theme: boolean }
      | undefined;
    readonly version?: (id: string) => string | undefined;
    readonly ensure: (
      id: string,
      frequency: "daily" | "weekly" | "open" | "manual" | "now",
      request?: LauncherRequest,
      closedVersion?: string,
    ) => Promise<{ readonly url: string; readonly version: string; readonly checkedAt: number }>;
    readonly status: (id: string) => Promise<{
      readonly version?: string;
      readonly sha256?: string;
      readonly previousVersion?: string;
      readonly previousSha256?: string;
      readonly canRollback: boolean;
      readonly skippedSha256?: string;
      readonly skippedVersion?: string;
      readonly sourceVersion?: string;
      readonly rollbackBlockedReason?: string;
    }>;
    readonly rollback: (
      id: string,
      expectedVersion: string,
      expectedSha256?: string,
    ) => Promise<{ readonly url: string; readonly version: string; readonly checkedAt: number }>;
  };
  readonly source?: {
    readonly editApp?: (
      input: PhoneDispatch,
    ) => Promise<
      | PhoneAppChat
      | { ready: true }
      | { readonly errorReason: DesktopHandoffErrorReason; readonly errorDetail?: string }
      | undefined
    >;
    readonly phoneRequests?: ReturnType<
      typeof import("../../electron/PhoneRequests.ts").createPhoneRequests
    >;
    readonly phoneApps?: import("../../electron/PhoneApps.ts").PhoneApps;
    /** Apps installed in the Store that a phone could open once customized. */
    readonly installedPhoneApps?: () => ReadonlyArray<{ id: string; name: string }>;
    readonly editorEdition?: (
      id: string,
      version: string,
    ) => Promise<{ readonly id: string } | undefined>;
    readonly handle: (request: Record<string, unknown>) => Promise<Record<string, unknown>>;
  };
  readonly t3Supported: boolean;
}

export interface InstalledLauncherPackages {
  readonly serve: (request: Request) => Promise<Response>;
  readonly handoff: DesktopLauncherHandoffRuntime;
  readonly captureSources?: AppViewCaptureSources;
}

export const installLauncherPackages = Effect.fn("desktop.ipc.launcherPackages")(function* (
  directory: string,
  origin: string,
  transport?: CommunityTransport,
  ensureBackgroundMain?: Effect.Effect<Option.Option<Electron.BrowserWindow>>,
  isQuitting = () => false,
) {
  const ipc = yield* DesktopIpc.DesktopIpc;
  let resolveEditorEdition: LauncherPackageHooks["resolveEdition"];
  let isOpen: LauncherPackageHooks["isOpen"];
  let beforeEditorRemove: LauncherPackageHooks["onBeforeRemove"];
  let beforeEditorUpgrade: LauncherPackageHooks["onBeforeUpgrade"];
  let beforeEditorRollback:
    | ((context: {
        readonly id: string;
        readonly from: { readonly version: string; readonly sha256: string };
        readonly to: { readonly version: string; readonly sha256: string };
      }) => Promise<
        | {
            readonly commit: () => Promise<void>;
            readonly revert?: () => Promise<void>;
            readonly finalize?: () => Promise<void>;
          }
        | undefined
      >)
    | undefined;
  let reconcileEditorRollback:
    | ((context: {
        readonly id: string;
        readonly from: { readonly version: string; readonly sha256: string };
        readonly to: { readonly version: string; readonly sha256: string };
      }) => Promise<"completed" | "reverted">)
    | undefined;
  let inspectEditorStatus:
    | ((context: {
        readonly id: string;
        readonly version: string;
        readonly previousVersion?: string;
      }) => Promise<
        | {
            readonly sourceVersion?: string;
            readonly rollbackBlockedReason?: string;
          }
        | undefined
      >)
    | undefined;
  const catalog = [
    ...artcraftCatalog,
    ...(skylineRelease ? [{ id: skylineSource.id, web: skylineRelease }] : []),
    ...(jspaintRelease ? [{ id: jspaintSource.id, web: jspaintRelease }] : []),
  ];
  // PostHog sign-in runs here, in the main process. The page it draws never receives a token.
  const hostContext = yield* Effect.context<never>();
  const runHost = Effect.runPromiseWith(hostContext);
  const safeStorage = yield* Effect.serviceOption(ElectronSafeStorage.ElectronSafeStorage);
  const shell = yield* Effect.serviceOption(ElectronShell.ElectronShell);
  const environment = yield* Effect.serviceOption(DesktopEnvironment.DesktopEnvironment);
  const posthogAuth = createPosthogAuth({
    store: createPosthogSecretStore(
      directory,
      Option.isSome(safeStorage)
        ? {
            available: () => runHost(safeStorage.value.isEncryptionAvailable),
            encrypt: (value) => runHost(safeStorage.value.encryptString(value)),
            decrypt: (value) => runHost(safeStorage.value.decryptString(value)),
          }
        : undefined,
    ),
    openExternal: (url) =>
      Option.isSome(shell) ? runHost(shell.value.openExternal(url)) : Promise.resolve(false),
    configuredClients: () => readPosthogClientIds(process.env),
  });
  yield* Effect.addFinalizer(() => Effect.sync(() => posthogAuth.close()));
  // Claude and Codex reach PostHog's MCP server through this loopback proxy, so the sign-in above
  // is the only one. The backend finds it in the state directory, next to the launcher cache.
  const posthogMcpProxy = yield* Effect.promise(() =>
    startPosthogMcpProxy({
      auth: posthogAuth,
      discoveryFile: NodePath.join(NodePath.dirname(directory), POSTHOG_MCP_DISCOVERY_FILE),
    }).catch(() => undefined),
  );
  if (posthogMcpProxy) {
    yield* Effect.addFinalizer(() => Effect.promise(() => posthogMcpProxy.close()));
  }
  const posthogHost = createPosthogHost(posthogAuth, { gate: posthogRequestGate });
  const packages = createLauncherPackages(directory, origin, catalog, Date.now, {
    ...(Option.isSome(environment) ? { desktopVersion: environment.value.appVersion } : {}),
    posthogHost,
    resolveEdition: (id, packageVersion) =>
      resolveEditorEdition?.(id, packageVersion) ?? Promise.resolve(undefined),
    isOpen: (id) => isOpen?.(id) ?? false,
    onBeforeRemove: async (id) => {
      if (!beforeEditorRemove) throw new Error("Editor cleanup is unavailable.");
      await beforeEditorRemove(id);
    },
    onBeforeUpgrade: (context) => beforeEditorUpgrade?.(context) ?? Promise.resolve(),
    onBeforeRollback: (context) => beforeEditorRollback?.(context) ?? Promise.resolve(undefined),
    reconcileRollback: (context) =>
      reconcileEditorRollback?.(context) ?? Promise.resolve("reverted" as const),
    inspectStatus: (context) => inspectEditorStatus?.(context) ?? Promise.resolve(undefined),
    async verifyArchive({ id, readEntryText }) {
      const canvasId = expectedCanvasIds[id];
      if (!canvasId) return;
      const html = await readEntryText("index.html");
      if (!html.includes(canvasId)) {
        throw new Error(`Incompatible ${id} package: missing #${canvasId} entry surface.`);
      }
    },
  });
  yield* Effect.addFinalizer(() => Effect.sync(() => packages.close()));

  // DesktopIpc verifies the app window and main frame. Also bind the operation to its document.
  function invoke<T>(event: DesktopIpc.DesktopIpcInvokeEvent | undefined, run: () => Promise<T>) {
    const frame = event?.senderFrame as Electron.WebFrameMain | undefined;
    if (!frame?.url.startsWith(origin + "/")) {
      return Effect.fail(new LauncherPackageError({ message: "Untrusted launcher origin" }));
    }
    return Effect.tryPromise({
      try: run,
      catch: (cause) =>
        new LauncherPackageError({
          message: cause instanceof Error ? cause.message : "Launcher package operation failed",
        }),
    });
  }

  yield* ipc.handle(
    DesktopIpc.makeIpcMethod({
      channel: Channels.LAUNCHER_ENSURE_CHANNEL,
      payload: Schema.Struct({
        id: Schema.String,
        frequency: Schema.Literals(["daily", "weekly", "open", "manual", "now"]),
        closedVersion: Schema.optional(Schema.NonEmptyString),
      }),
      result: Schema.Struct({
        url: Schema.String,
        version: Schema.String,
        checkedAt: Schema.Number,
      }),
      handler: ({ id, frequency, closedVersion }, event) =>
        invoke(event, () => packages.ensure(id, frequency, undefined, closedVersion)),
    }),
  );
  yield* ipc.handle(
    DesktopIpc.makeIpcMethod({
      channel: Channels.LAUNCHER_STATUS_CHANNEL,
      payload: Schema.String,
      result: Schema.Struct({
        version: Schema.optional(Schema.String),
        sha256: Schema.optional(Schema.String),
        previousVersion: Schema.optional(Schema.String),
        previousSha256: Schema.optional(Schema.String),
        canRollback: Schema.Boolean,
        skippedSha256: Schema.optional(Schema.String),
        skippedVersion: Schema.optional(Schema.String),
        sourceVersion: Schema.optional(Schema.String),
        rollbackBlockedReason: Schema.optional(Schema.String),
      }),
      handler: (id, event) => invoke(event, () => packages.status(id)),
    }),
  );
  yield* ipc.handle(
    DesktopIpc.makeIpcMethod({
      channel: Channels.LAUNCHER_ROLLBACK_CHANNEL,
      payload: Schema.Struct({
        id: Schema.String,
        expectedVersion: Schema.NonEmptyString,
        expectedSha256: Schema.optional(Schema.NonEmptyString),
      }),
      result: Schema.Struct({
        url: Schema.String,
        version: Schema.String,
        checkedAt: Schema.Number,
      }),
      handler: ({ id, expectedVersion, expectedSha256 }, event) =>
        invoke(event, () => packages.rollback(id, expectedVersion, expectedSha256)),
    }),
  );
  yield* ipc.handle(
    DesktopIpc.makeIpcMethod({
      channel: Channels.LAUNCHER_REMOVE_CHANNEL,
      payload: Schema.String,
      result: Schema.Void,
      handler: (id, event) => invoke(event, () => packages.remove(id)),
    }),
  );
  if (process.versions.electron) {
    const release = yield* HostProcess.KernelRelease;
    const cutout = createPhotoCutout(
      Option.isSome(environment) ? photoCutoutExecutable(environment.value, release) : undefined,
    );
    yield* Effect.addFinalizer(() => Effect.sync(cutout.close));
    yield* ipc.handle(
      DesktopIpc.makeIpcMethod({
        channel: Channels.LAUNCHER_CUTOUT_CHANNEL,
        // Validate binary lengths in the handler before allocating, without reflecting pixels in errors.
        payload: Schema.Unknown,
        result: Schema.Unknown,
        handler: (payload, event) =>
          invoke(event, () => cutout.handle(payload, event?.sender as Electron.WebContents)),
      }),
    );
    const Electron = yield* Effect.promise(() => import("electron"));
    isOpen = (id) => editionScope(Electron.webContents.getAllWebContents(), id).views > 0;
    const { attachEditorDownloadBridge } = yield* Effect.promise(
      () => import("../../electron/EditorDownloadBridge.ts"),
    );
    if (Electron.session?.defaultSession) {
      const { BrowserWindow } = Electron;
      const detachDownloadBridge = attachEditorDownloadBridge(
        Electron.session.defaultSession,
        (contents) => {
          // A <webview> guest has no window of its own; its sheet attaches to the embedder's.
          const guest = contents as Electron.WebContents;
          return (
            BrowserWindow.fromWebContents(guest) ??
            (guest.hostWebContents && BrowserWindow.fromWebContents(guest.hostWebContents))
          );
        },
      );
      yield* Effect.addFinalizer(() => Effect.sync(() => detachDownloadBridge()));
    }
    const { createSourceLauncher, sourceRequest, decodeEditionSwitch } = yield* Effect.promise(
      () => import("../../electron/SourceLauncher.ts"),
    );
    const t3Supported =
      (yield* HostProcess.Platform) === "darwin" && (yield* HostProcess.Architecture) === "arm64";
    // Team mods read the signed-in Labs session in the Dispatch partition, when the preview
    // manager exists (it does in the app, not in bare IPC tests).
    const previewManager = yield* Effect.serviceOption(PreviewManager.PreviewManager);
    const backendPool = yield* Effect.serviceOption(DesktopBackendPool.DesktopBackendPool);
    const localAuth = yield* Effect.serviceOption(
      DesktopLocalEnvironmentAuth.DesktopLocalEnvironmentAuth,
    );
    const desktopWebLinks = yield* Effect.serviceOption(DesktopWebLinks.DesktopWebLinks);
    const electronWindow = yield* Effect.serviceOption(ElectronWindow.ElectronWindow);
    const runPromise = Effect.runPromiseWith(yield* Effect.context<never>());
    const [
      { createLabsTeamTransport },
      { createHttpTeamService },
      { createLoopbackGhosttyHudBackendBridge },
      appProfile,
      { resolvePartitionScope },
    ] = yield* Effect.promise(() =>
      Promise.all([
        import("../../electron/TeamModTransport.ts"),
        import("../../electron/TeamModClient.ts"),
        import("../../electron/GhosttyHud.ts"),
        import("@agent-native/shell/appProfile"),
        import("./preview.ts"),
      ]),
    );
    const ghosttyHudBackend =
      Option.isSome(backendPool) && Option.isSome(localAuth)
        ? createLoopbackGhosttyHudBackendBridge({
            getServerAuth: () =>
              runPromise(
                Effect.gen(function* () {
                  const primary = yield* backendPool.value.primary;
                  const config = yield* primary.currentConfig;
                  if (Option.isNone(config)) return null;
                  const token = yield* localAuth.value.getBearerTokenFor(primary);
                  return { httpBaseUrl: config.value.httpBaseUrl.href, token };
                }).pipe(Effect.orElseSucceed(() => null)),
              ),
            openConnectProvider: (provider) =>
              runPromise(
                Effect.gen(function* () {
                  if (Option.isSome(desktopWebLinks)) {
                    yield* desktopWebLinks.value.receive(
                      `t3code://ghostty-connect?provider=${provider}`,
                    );
                  }
                  if (Option.isSome(electronWindow)) {
                    const mainWin = yield* electronWindow.value.currentMainOrFirst;
                    if (Option.isSome(mainWin)) {
                      yield* electronWindow.value.reveal(mainWin.value);
                    }
                  }
                }).pipe(Effect.orElseSucceed(() => undefined)),
              ),
          })
        : undefined;
    const { WebContentsView } = Electron;
    const transportFor = Option.isSome(previewManager)
      ? (environmentId: string | undefined, personal = false) => {
          if (!environmentId) return undefined;
          const { scope, persistent, namespace } = resolvePartitionScope(
            environmentId,
            appProfile.encodeAppProfileId(appProfile.LABS_WORKSPACE_ID, "dispatch"),
          );
          return createLabsTeamTransport(
            () => runPromise(previewManager.value.getBrowserSession(scope, persistent, namespace)),
            (session) =>
              new WebContentsView({
                webPreferences: {
                  session,
                  sandbox: true,
                  contextIsolation: true,
                  nodeIntegration: false,
                  javascript: false,
                },
              }),
            personal,
          );
        }
      : undefined;
    const launcher = createSourceLauncher(
      directory,
      origin,
      packages.version,
      t3Supported,
      undefined,
      (id, transfer) => packages.ensure(id, "manual", transfer),
      transport,
      (env) => {
        const client = transportFor?.(env);
        return client && createHttpTeamService(client);
      },
      undefined,
      ghosttyHudBackend,
      (env) => transportFor?.(env, true),
      posthogHost.phone,
    );
    resolveEditorEdition = launcher.editorEdition;
    beforeEditorRemove = launcher.beforeEditorRemove;
    beforeEditorUpgrade = launcher.beforeEditorUpgrade;
    beforeEditorRollback = launcher.beforeEditorRollback;
    reconcileEditorRollback = launcher.reconcileEditorRollback;
    inspectEditorStatus = launcher.inspectEditorStatus;
    const PHONE_EDIT_UNTHROTTLE_IDLE_MS = 15 * 60_000;
    let unthrottledContents: Electron.WebContents | null = null;
    let onUnthrottledDestroyed: (() => void) | null = null;
    let unthrottleTimer: ReturnType<typeof setTimeout> | null = null;
    const releasePhoneEditThrottleHold = () => {
      if (unthrottleTimer) {
        clearTimeout(unthrottleTimer);
        unthrottleTimer = null;
      }
      if (unthrottledContents) {
        if (onUnthrottledDestroyed && !unthrottledContents.isDestroyed()) {
          unthrottledContents.off("destroyed", onUnthrottledDestroyed);
        }
        holdBackgroundThrottlingOff(unthrottledContents, "phone-edit", false);
        unthrottledContents = null;
        onUnthrottledDestroyed = null;
      }
    };
    const keepPhoneEditUnthrottled = (contents: Electron.WebContents) => {
      if (contents.isDestroyed()) return;
      if (unthrottledContents !== contents) {
        if (unthrottledContents) releasePhoneEditThrottleHold();
        unthrottledContents = contents;
        onUnthrottledDestroyed = () => {
          if (unthrottledContents === contents) releasePhoneEditThrottleHold();
        };
        contents.once("destroyed", onUnthrottledDestroyed);
      }
      holdBackgroundThrottlingOff(contents, "phone-edit", true);
      if (unthrottleTimer) clearTimeout(unthrottleTimer);
      // oxlint-disable-next-line effecttsgo/global-timers -- Releases background throttling hold when Electron phone edits go idle.
      unthrottleTimer = setTimeout(releasePhoneEditThrottleHold, PHONE_EDIT_UNTHROTTLE_IDLE_MS);
    };
    yield* Effect.addFinalizer(() => Effect.sync(releasePhoneEditThrottleHold));
    yield* Effect.addFinalizer(() => Effect.promise(() => launcher.dispose()));
    yield* ipc.handle(
      DesktopIpc.makeIpcMethod({
        channel: Channels.LAUNCHER_SOURCE_CHANNEL,
        payload: sourceRequest,
        result: Schema.Unknown,
        handler: (request, event) =>
          invoke(event, async () => {
            // The source build is large. Do not start it for an app whose sign-in cannot work.
            if (
              request.action === "editorInstall" &&
              request.id === "posthog" &&
              !(await posthogAuth.available())
            ) {
              throw new Error(
                "PostHog sign-in is not available right now, so nothing was downloaded. Check your connection and try again.",
              );
            }
            const sender = event?.sender as Electron.WebContents | undefined;
            if (sender && unthrottledContents === sender) keepPhoneEditUnthrottled(sender);
            const scope = () =>
              editionScope(Electron.webContents.getAllWebContents(), request.id!, sender?.id);
            const command = decodeEditionSwitch(request);
            if (command?.tag === "Cancel") return await cancelEditionSwitch(command.switchId);
            if (command?.tag === "Hold")
              return {
                held: await holdEdition(
                  command,
                  () => Electron.webContents.getAllWebContents(),
                  editionNotice(
                    () => Electron.webContents.getAllWebContents(),
                    command.id,
                    sender?.id,
                  ),
                  sender?.id,
                ),
              };
            if (command?.tag === "Commit")
              return await switchEdition(
                command,
                () => Electron.webContents.getAllWebContents(),
                (enabled, commit) => launcher.handle({ ...request, enabled }, sender, commit),
                async () => ({
                  ...((await launcher.handle(
                    { action: "editorStatus", id: command.id },
                    sender,
                  )) as object),
                  frames: scope(),
                }),
                async () => (sender ? await figcraftSaved(sender) : false),
              );
            const reply = await launcher.handle(request, sender);
            if (request.action === "editorStatus" && request.id)
              return { ...(reply as object), frames: scope() };
            return reply;
          }),
      }),
    );
    const serve = (request: Request) =>
      new URL(request.url).hostname.endsWith(".localapp.invalid")
        ? launcher.serve(request)
        : packages.serve(request);
    return {
      serve,
      captureSources: launcher.captureSources,
      handoff: {
        packages,
        source: {
          phoneApps: launcher.phoneApps,
          installedPhoneApps: launcher.installedPhoneApps,
          phoneRequests: launcher.phoneRequests,
          ...(Option.isSome(electronWindow)
            ? {
                editApp: async function editApp(input: PhoneDispatch) {
                  let main = Option.getOrUndefined(await runPromise(electronWindow.value.main));
                  if ((!main || main.isDestroyed()) && ensureBackgroundMain) {
                    main = Option.getOrUndefined(await runPromise(ensureBackgroundMain));
                  }
                  if (!main || main.isDestroyed()) {
                    return {
                      errorReason: "unavailable" as const,
                      errorDetail: "Agent Native is not open on this Mac.",
                    };
                  }
                  // Minimized or closed-window background edits must not stall under Chromium throttling.
                  keepPhoneEditUnthrottled(main.webContents);
                  const targetWindow = main;
                  const ready = () =>
                    !targetWindow.isDestroyed() &&
                    !targetWindow.webContents.isDestroyed() &&
                    !targetWindow.webContents.isCrashed() &&
                    !targetWindow.webContents.isLoadingMainFrame() &&
                    targetWindow.webContents.mainFrame.url.startsWith(origin + "/");
                  if (!ready()) {
                    await new Promise<void>((resolve) => {
                      const finish = () => {
                        clearTimeout(timer);
                        if (!targetWindow.isDestroyed()) {
                          targetWindow.webContents.off("did-finish-load", onLoad);
                          targetWindow.off("closed", finish);
                        }
                        resolve();
                      };
                      const onLoad = () => {
                        if (ready()) finish();
                      };
                      // Repeated crashes can delay the next reload by a full recovery window.
                      const backoff =
                        targetWindow.webContents.isCrashed() &&
                        (input.action === "stop" || input.action === "recover")
                          ? ElectronWindow.RENDERER_RECOVERY_WINDOW_MS
                          : 0;
                      // oxlint-disable-next-line effecttsgo/global-timers -- Bounds wait for a hidden BrowserWindow main frame load.
                      const timer = setTimeout(finish, backoff + 15_000);
                      targetWindow.webContents.on("did-finish-load", onLoad);
                      targetWindow.once("closed", finish);
                    });
                  }
                  if (!ready())
                    return {
                      errorReason: "unavailable" as const,
                      errorDetail: "Agent Native is not open on this Mac.",
                    };
                  const { MessageChannelMain } = await import("electron");
                  const { port1, port2 } = new MessageChannelMain();
                  const deadline = (await runPromise(Clock.currentTimeMillis)) + 30_000;
                  const timeout = AbortSignal.timeout(30_000);
                  return new Promise<
                    | PhoneAppChat
                    | { ready: true }
                    | {
                        readonly errorReason: DesktopHandoffErrorReason;
                        readonly errorDetail?: string;
                      }
                    | undefined
                  >((resolve) => {
                    const stop = () => resolve(undefined);
                    timeout.addEventListener("abort", stop, { once: true });
                    // The old port can close before Electron announces the lost document.
                    // For observed turns, let that event or the bounded timeout settle the call.
                    if (input.action !== "send" && input.action !== "recover")
                      port1.once("close", stop);
                    port1.once("message", ({ data }) => {
                      if (typeof data === "string" && data.length && data.length <= 256) {
                        resolve({ threadId: data });
                      } else if (data && typeof data === "object") {
                        const obj = data as Record<string, unknown>;
                        if (input.action === "check" && obj.ready === true) {
                          resolve({ ready: true });
                          return;
                        }
                        if (
                          typeof obj.threadId === "string" &&
                          obj.threadId.length > 0 &&
                          obj.threadId.length <= 256
                        ) {
                          resolve({ threadId: obj.threadId });
                          return;
                        }
                        if (typeof obj.errorReason === "string") {
                          resolve({
                            errorReason: obj.errorReason as DesktopHandoffErrorReason,
                            ...(typeof obj.errorDetail === "string"
                              ? { errorDetail: obj.errorDetail }
                              : {}),
                          });
                          return;
                        }
                        stop();
                      } else {
                        stop();
                      }
                    });
                    if (input.action === "send" || input.action === "recover") {
                      const contents = main.webContents;
                      const requests = launcher.phoneRequests;
                      const { signal } = requests.operation(input.id, input.messageId);
                      signal.throwIfAborted();
                      const detach = () => {
                        contents.off("destroyed", lost);
                        contents.off("render-process-gone", lost);
                        contents.off("did-navigate", lost);
                        signal.removeEventListener("abort", detach);
                      };
                      const lost = () => {
                        detach();
                        // Transfer ownership before a late close or timeout can fail the new observer.
                        resolve({ ready: true });
                        if (isQuitting() || signal.aborted) return;
                        void requests.rendererLost(input.messageId, editApp).catch(() => {});
                      };
                      contents.once("destroyed", lost);
                      contents.once("render-process-gone", lost);
                      contents.once("did-navigate", lost);
                      signal.addEventListener("abort", detach, { once: true });
                    }
                    if (!ready()) {
                      stop();
                      return;
                    }
                    port1.start();
                    main.webContents.mainFrame.postMessage(
                      LAUNCHER_PHONE_EDIT_CHANNEL,
                      { input, deadline },
                      [port2],
                    );
                  }).finally(() => port1.close());
                },
              }
            : {}),
          editorEdition: launcher.editorEdition,
          handle: (request) =>
            launcher.handle(Schema.decodeUnknownSync(sourceRequest)(request)) as Promise<
              Record<string, unknown>
            >,
        },
        t3Supported,
      },
    } satisfies InstalledLauncherPackages;
  }
  return {
    serve: packages.serve,
    handoff: {
      packages,
      t3Supported: false,
    },
  } satisfies InstalledLauncherPackages;
});
