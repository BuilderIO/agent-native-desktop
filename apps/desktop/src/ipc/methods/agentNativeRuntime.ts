// oxlint-disable effecttsgo/global-fetch-in-effect -- The card probe uses a bounded, unauthenticated fetch without browser session cookies.
import { bootLocalNative } from "../../native/LocalNative.ts";
import { createDesktopHostedExecution } from "../../native/HostedNative.ts";
import * as DesktopNativeChannel from "../../native/DesktopNativeChannel.ts";
import * as Electron from "electron";
import { LocalConnections } from "@agent-native/workspaces/localConnections";
import {
  normalizeWorkspaceOrigin,
  registerLocalAppOrigins,
  setConnectedDesktopWorkspaces,
} from "@agent-native/shell/appProfile";
import { DesktopHostedWorkspace } from "@t3tools/contracts/ipc";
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
import { withLocalModWork } from "../../electron/LocalModActivity.ts";
import * as DesktopIpc from "../DesktopIpc.ts";
import * as Channels from "../channels.ts";
import { installWorkspaceIpc } from "./workspaces.ts";

class WorkspaceServiceOpenError extends Schema.TaggedError<WorkspaceServiceOpenError>()(
  "WorkspaceServiceOpenError",
  { cause: Schema.Defect() },
) {}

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

    const hosted = options.runtime
      ? undefined
      : createDesktopHostedExecution({
          getWindow: () => getWindow(),
          resourcesPath: environment.resourcesPath,
          stateDir: environment.stateDir,
        });
    yield* Effect.addFinalizer(() => Effect.sync(() => hosted?.close()));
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
      Effect.tryPromise({
        catch: (cause) => new WorkspaceServiceOpenError({ cause }),
        try: () =>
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
      }),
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
    yield* ipc.handle(
      DesktopIpc.makeIpcMethod({
        channel: Channels.HOSTED_WORKSPACES_PROBE_CHANNEL,
        payload: Schema.String,
        result: Schema.Unknown,
        handler: (input, event) =>
          Effect.promise(async () => {
            trusted(event);
            const origin = normalizeWorkspaceOrigin(input);
            const response = await fetch(`${origin}/.well-known/agent-card.json`, {
              credentials: "omit",
              redirect: "error",
              signal: AbortSignal.timeout(10_000),
            });
            if (!response.ok) throw new Error("Workspace did not respond");
            const card: unknown = await response.json();
            trusted(event);
            return card;
          }),
      }),
    );
    yield* ipc.handle(
      DesktopIpc.makeIpcMethod({
        channel: Channels.HOSTED_WORKSPACES_SYNC_CHANNEL,
        payload: Schema.Array(DesktopHostedWorkspace),
        result: Schema.Void,
        handler: (workspaces, event) =>
          Effect.sync(() => {
            trusted(event);
            setConnectedDesktopWorkspaces(workspaces);
          }),
      }),
    );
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
              : await withLocalModWork(() =>
                  Electron.dialog
                    .showOpenDialog(getWindow()!, { properties: ["openDirectory"] })
                    .then((result) => (result.canceled ? null : (result.filePaths[0] ?? null))),
                );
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
