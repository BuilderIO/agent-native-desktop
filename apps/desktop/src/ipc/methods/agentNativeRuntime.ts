import { disposeBuilderAuthResources } from "../../native/BuilderAuthFinalizer.ts";
import { bootLocalNative } from "../../native/LocalNative.ts";
import { createDesktopHostedExecution } from "../../native/HostedNative.ts";
import * as DesktopNativeChannel from "../../native/DesktopNativeChannel.ts";
import { classifyBuilderAuthLaunch } from "../../native/BuilderAuthBackground.ts";
import { builderAuthLeaseId } from "../../native/BuilderAuthLeaseV3.ts";
import {
  builderAuthLauncherDescriptors,
  createBuilderAuthLauncherStream,
} from "../../native/BuilderAuthLauncherStream.ts";
import * as Electron from "electron";
import { LocalConnections } from "@agent-native/workspaces/localConnections";
import { registerLocalAppOrigins } from "@agent-native/shell/appProfile";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { createPairingOwner, type PendingNativeHostInstall } from "@agent-native/runtime/pairing";
import type { Result } from "@agent-native/runtime/core";
import { createRootRuntime } from "@agent-native/runtime/root";
import { WorkspaceService } from "@agent-native/workspaces/service";
import {
  hostIdentitySource,
  privateFileStorage,
  unavailableIdentityOwner,
} from "@agent-native/workspaces/host";
import * as DesktopEnvironment from "../../app/DesktopEnvironment.ts";
import * as ElectronWindow from "../../electron/ElectronWindow.ts";
import * as DesktopIpc from "../DesktopIpc.ts";
import * as Channels from "../channels.ts";
import { installWorkspaceIpc } from "./workspaces.ts";

const Connection = Schema.Struct({
  authority: Schema.String,
  workspaceId: Schema.String,
  kind: Schema.Literals(["hosted", "local-private"]),
});
const Identity = Schema.Struct({
  authority: Schema.String,
  workspaceId: Schema.String,
  principalId: Schema.String,
  epoch: Schema.String,
  revocation: Schema.String,
});
const Caller = Schema.Struct({
  connection: Connection,
  identity: Identity,
  environmentId: Schema.String,
  sessionId: Schema.String,
  threadId: Schema.String,
  runId: Schema.String,
  target: Schema.String,
  generation: Schema.String,
});
const Approval = Schema.Struct({
  id: Schema.String,
  capability: Schema.String,
  expiresAt: Schema.Number,
  context: Caller,
  extensionId: Schema.optional(Schema.String),
  profileRoot: Schema.optional(Schema.String),
  browserTarget: Schema.optional(
    Schema.Struct({
      tabId: Schema.Number,
      url: Schema.String,
      origins: Schema.Array(Schema.String),
      title: Schema.String,
    }),
  ),
});
const Decision = Schema.Union([
  Schema.Struct({ status: Schema.Literal("ok"), value: Schema.Undefined }),
  Schema.Struct({
    status: Schema.Literals([
      "unavailable",
      "unauthenticated",
      "revoked",
      "denied",
      "undeclared",
      "expired",
      "invalid",
    ]),
  }),
]);

const BrowserControlState = Schema.Union([
  Schema.Struct({ status: Schema.Literal("unavailable") }),
  Schema.Struct({
    status: Schema.Literal("available"),
    enabled: Schema.Boolean,
    extensionStatus: Schema.Literals(["connected", "read-only", "unavailable"]),
  }),
]);
type BrowserSettings = {
  getState(): Promise<typeof BrowserControlState.Type>;
  setEnabled(enabled: boolean): Promise<typeof BrowserControlState.Type>;
};

export interface AgentNativeRuntimeOptions {
  readonly browserSettings?: BrowserSettings;
  readonly scopedBrowserSettings?: BrowserSettings;
  readonly runtime?: ReturnType<typeof createRootRuntime>;
  readonly workspaces?: WorkspaceService;
  readonly prepareChromePairing?: (
    runtime: ReturnType<typeof createRootRuntime>,
  ) => Promise<Result<PendingNativeHostInstall>>;
  readonly pickLocalFolder?: () => Promise<string | null>;
}

export const installAgentNativeRuntime = Effect.fn("desktop.ipc.installAgentNativeRuntime")(
  function* (options: AgentNativeRuntimeOptions = {}) {
    const environment = yield* DesktopEnvironment.DesktopEnvironment;
    const windowOwner = yield* ElectronWindow.ElectronWindow;
    const ipc = yield* DesktopIpc.DesktopIpc;
    const context = yield* Effect.context<never>();
    const getWindow = () => Option.getOrNull(Effect.runSyncWith(context)(windowOwner.main));

    // QA-only, default OFF: the launcher must have set the dedicated flag on an isolated launch and
    // handed this process the private descriptor pair. Product launches take none of these branches,
    // so no descriptor is wrapped or closed on the daily path.
    const builderAuthLaunch = options.runtime
      ? undefined
      : (() => {
          const classification = classifyBuilderAuthLaunch({
            argv: process.argv,
            env: process.env,
          });
          // A product or half-attested launch never wraps a descriptor and never reads a lease.
          if (classification.kind !== "qa-background") return undefined;
          // Every failure below leaves the QA declaration in place without a usable broker, so the
          // connect is terminal-unavailable. It must never become the daily browser path.
          const leaseId = builderAuthLeaseId(process.argv);
          const descriptors = builderAuthLauncherDescriptors(process.argv);
          if (leaseId === undefined || descriptors === undefined)
            return { classification, terminal: true as const };
          try {
            const launcher = createBuilderAuthLauncherStream(descriptors);
            return { classification, terminal: false as const, leaseId, launcher };
          } catch {
            // A protected/duplicate descriptor or a failed wrap is terminal, never a fallback.
            return { classification, terminal: true as const };
          }
        })();
    const hosted = options.runtime
      ? undefined
      : createDesktopHostedExecution({
          getWindow: () => getWindow(),
          resourcesPath: environment.resourcesPath,
          stateDir: environment.stateDir,
          ...(builderAuthLaunch === undefined
            ? {}
            : {
                builderAuth: {
                  classification: builderAuthLaunch.classification,
                  ...(builderAuthLaunch.terminal ? {} : { leaseId: builderAuthLaunch.leaseId }),
                  ...(builderAuthLaunch.terminal
                    ? {}
                    : { stream: builderAuthLaunch.launcher.stream }),
                },
              }),
        });
    // One ordered exit path: close owned targets (and report what could not be confirmed), then
    // release the QA descriptor pair. Never the other way round, or in-flight closes are cut off.
    yield* Effect.addFinalizer(() =>
      Effect.promise(() =>
        disposeBuilderAuthResources({
          ...(hosted ? { host: hosted } : {}),
          ...(builderAuthLaunch?.terminal === false
            ? { launcher: builderAuthLaunch.launcher }
            : {}),
        }),
      ),
    );
    const privateChannel = yield* Effect.serviceOption(DesktopNativeChannel.DesktopNativeChannel);
    if (hosted && Option.isSome(privateChannel)) {
      const stop = privateChannel.value.install(hosted.handle);
      yield* Effect.addFinalizer(() => Effect.sync(stop));
    }
    const runtime = yield* Effect.acquireRelease(
      Effect.sync(() => options.runtime ?? hosted!.runtime),
      (value) => Effect.sync(() => value.shutdown()),
    );
    const chromePairing = yield* Effect.acquireRelease(
      Effect.sync(() =>
        createPairingOwner({
          approvals: runtime.approvals,
          ...(options.prepareChromePairing
            ? { prepare: () => options.prepareChromePairing!(runtime) }
            : {}),
        }),
      ),
      (owner) => Effect.sync(() => owner.close()),
    );
    const locals = yield* Effect.acquireRelease(
      Effect.sync(
        () =>
          new LocalConnections(
            privateFileStorage(
              environment.path.join(environment.stateDir, "agent-native-local-folders.json"),
            ),
          ),
      ),
      (value) => Effect.sync(() => value.dispose()),
    );
    const workspaces = yield* Effect.acquireRelease(
      Effect.tryPromise(() =>
        options.workspaces
          ? Promise.resolve(options.workspaces)
          : WorkspaceService.open(
              privateFileStorage(
                environment.path.join(environment.stateDir, "agent-native-workspaces.json"),
              ),
              hostIdentitySource({
                hosted: unavailableIdentityOwner,
                localPrivate: {
                  current: (connection) => {
                    const state = locals.current(connection);
                    return state.status === "ok"
                      ? { status: "authenticated" as const, identity: state.value }
                      : { status: "unavailable" as const };
                  },
                  subscribe: (listener) => locals.subscribe(listener),
                },
              }),
              {
                read: (connection, identity, signal) =>
                  connection.kind === "local-private"
                    ? locals.read(connection, identity, signal)
                    : Promise.resolve({ status: "unsupported" as const }),
              },
            ),
      ),
      (value) => Effect.sync(() => value.dispose()),
    );
    const trusted = (event?: DesktopIpc.DesktopIpcInvokeEvent) => {
      const window = getWindow();
      if (
        !window ||
        window.isDestroyed() ||
        window.webContents.isDestroyed() ||
        !event ||
        event.sender.id !== window.webContents.id ||
        event.senderFrame !== window.webContents.mainFrame
      )
        throw new Error("Untrusted native approval sender");
    };
    if (!options.workspaces) yield* Effect.promise(() => locals.attach(workspaces));
    const localNative =
      environment.platform === "darwin" && !options.workspaces
        ? yield* Effect.acquireRelease(
            Effect.promise(() =>
              bootLocalNative({
                stateDir: environment.stateDir,
                resourcesPath: environment.resourcesPath,
              }),
            ),
            (host) => Effect.promise(() => host.close()),
          )
        : undefined;
    const updateOrigins = () => {
      registerLocalAppOrigins(
        workspaces.list().flatMap((metadata) => {
          if (metadata.connection.kind !== "local-private") return [];
          const snapshot = workspaces.snapshot(metadata.connection);
          return snapshot.status === "ok" || snapshot.status === "loading"
            ? snapshot.apps.flatMap((app) =>
                app.profileId ? [{ profileId: app.profileId, url: app.url }] : [],
              )
            : [];
        }),
      );
      localNative?.reconnect(locals.folders());
    };
    yield* Effect.acquireRelease(
      Effect.sync(() => {
        updateOrigins();
        return workspaces.subscribe(updateOrigins);
      }),
      (stop) =>
        Effect.sync(() => {
          stop();
          registerLocalAppOrigins([]);
        }),
    );
    yield* installWorkspaceIpc(workspaces, getWindow);
    const browserSettings = options.browserSettings ?? hosted?.browserSettings;
    const scopedBrowserSettings = options.scopedBrowserSettings ?? hosted?.scopedBrowserSettings;
    yield* ipc.handle(
      DesktopIpc.makeIpcMethod({
        channel: Channels.SCOPED_BROWSER_CONTROL_GET_CHANNEL,
        payload: Schema.Void,
        result: BrowserControlState,
        handler: (_payload, event) =>
          Effect.promise(async () => {
            trusted(event);
            const state = (await scopedBrowserSettings?.getState()) ?? {
              status: "unavailable" as const,
            };
            trusted(event);
            return state;
          }),
      }),
    );
    yield* ipc.handle(
      DesktopIpc.makeIpcMethod({
        channel: Channels.SCOPED_BROWSER_CONTROL_SET_CHANNEL,
        payload: Schema.Boolean,
        result: BrowserControlState,
        handler: (enabled, event) =>
          Effect.promise(async () => {
            trusted(event);
            const state = (await scopedBrowserSettings?.setEnabled(enabled)) ?? {
              status: "unavailable" as const,
            };
            trusted(event);
            return state;
          }),
      }),
    );
    yield* ipc.handle(
      DesktopIpc.makeIpcMethod({
        channel: Channels.BROWSER_CONTROL_GET_CHANNEL,
        payload: Schema.Void,
        result: BrowserControlState,
        handler: (_payload, event) =>
          Effect.promise(async () => {
            trusted(event);
            const state = (await browserSettings?.getState()) ?? { status: "unavailable" as const };
            trusted(event);
            return state;
          }),
      }),
    );
    yield* ipc.handle(
      DesktopIpc.makeIpcMethod({
        channel: Channels.BROWSER_CONTROL_SET_CHANNEL,
        payload: Schema.Boolean,
        result: BrowserControlState,
        handler: (enabled, event) =>
          Effect.promise(async () => {
            trusted(event);
            const state = (await browserSettings?.setEnabled(enabled)) ?? {
              status: "unavailable" as const,
            };
            trusted(event);
            return state;
          }),
      }),
    );
    yield* ipc.handle(
      DesktopIpc.makeIpcMethod({
        channel: "desktop:workspace-add-local",
        payload: Schema.Void,
        result: Schema.Literals(["ok", "cancelled", "unavailable"]),
        handler: (_input, event) =>
          Effect.promise(async () => {
            trusted(event);
            const folder = options.pickLocalFolder
              ? await options.pickLocalFolder()
              : await Electron.dialog
                  .showOpenDialog(getWindow()!, { properties: ["openDirectory"] })
                  .then((result) => (result.canceled ? null : (result.filePaths[0] ?? null)));
            trusted(event);
            if (!folder) return "cancelled" as const;
            const result = await locals.add(folder);
            if (result.status === "ok") await localNative?.attach(folder, true);
            return result.status === "ok" ? ("ok" as const) : ("unavailable" as const);
          }),
      }),
    );
    yield* ipc.handle(
      DesktopIpc.makeIpcMethod({
        channel: "desktop:workspace-retry-local",
        payload: Schema.Void,
        result: Schema.Void,
        handler: (_input, event) =>
          Effect.promise(async () => {
            trusted(event);
            await locals.retry();
            for (const folder of locals.folders()) await localNative?.attach(folder, true);
          }),
      }),
    );
    yield* ipc.handle(
      DesktopIpc.makeIpcMethod({
        channel: Channels.NATIVE_APPROVALS_LIST_CHANNEL,
        payload: Schema.Void,
        result: Schema.Array(Approval),
        handler: (_payload, event) =>
          Effect.sync(() => {
            trusted(event);
            if (hosted) return hosted.list();
            const pairs = chromePairing.list();
            return runtime.approvals
              .list()
              .map((approval) => pairs.find((pair) => pair.id === approval.id) ?? approval);
          }),
      }),
    );
    yield* ipc.handle(
      DesktopIpc.makeIpcMethod({
        channel: Channels.NATIVE_APPROVALS_DECIDE_CHANNEL,
        payload: Schema.Struct({ id: Schema.String, approve: Schema.Boolean }),
        result: Decision,
        handler: (payload, event) =>
          Effect.promise(async () => {
            trusted(event);
            if (hosted) return hosted.decide(payload.id, payload.approve);
            const pairing = chromePairing.list().some((item) => item.id === payload.id);
            if (pairing) {
              const status = await chromePairing.decide(payload.id, payload.approve);
              if (status === "installed" || status === "denied")
                return { status: "ok" as const, value: undefined };
              return {
                status:
                  status === "install-failed"
                    ? ("unavailable" as const)
                    : status === "missing"
                      ? ("invalid" as const)
                      : status,
              };
            }
            if (
              runtime.approvals
                .list()
                .some((item) => item.id === payload.id && item.capability === "chrome.pair")
            )
              return { status: "invalid" as const };
            return runtime.approvals.decide(payload.id, payload.approve);
          }),
      }),
    );
    return { runtime, workspaces, chromePairing };
  },
);
