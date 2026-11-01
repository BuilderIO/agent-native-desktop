import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { compiledNativeApps } from "@agent-native/native/server";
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

export interface AgentNativeRuntimeOptions {
  readonly runtime?: ReturnType<typeof createRootRuntime>;
  readonly workspaces?: WorkspaceService;
}

export const installAgentNativeRuntime = Effect.fn("desktop.ipc.installAgentNativeRuntime")(
  function* (options: AgentNativeRuntimeOptions = {}) {
    const environment = yield* DesktopEnvironment.DesktopEnvironment;
    const windowOwner = yield* ElectronWindow.ElectronWindow;
    const ipc = yield* DesktopIpc.DesktopIpc;
    const runtime = yield* Effect.acquireRelease(
      Effect.sync(() => options.runtime ?? createRootRuntime({ compiledApps: compiledNativeApps })),
      (value) => Effect.sync(() => value.shutdown()),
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
                localPrivate: unavailableIdentityOwner,
              }),
              { read: async () => ({ status: "unsupported" }) },
            ),
      ),
      (value) => Effect.sync(() => value.dispose()),
    );
    const context = yield* Effect.context<never>();
    const getWindow = () => Option.getOrNull(Effect.runSyncWith(context)(windowOwner.main));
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
    yield* installWorkspaceIpc(workspaces, getWindow);
    yield* ipc.handle(
      DesktopIpc.makeIpcMethod({
        channel: Channels.NATIVE_APPROVALS_LIST_CHANNEL,
        payload: Schema.Void,
        result: Schema.Array(Approval),
        handler: (_payload, event) =>
          Effect.sync(() => {
            trusted(event);
            return runtime.approvals.list();
          }),
      }),
    );
    yield* ipc.handle(
      DesktopIpc.makeIpcMethod({
        channel: Channels.NATIVE_APPROVALS_DECIDE_CHANNEL,
        payload: Schema.Struct({ id: Schema.String, approve: Schema.Boolean }),
        result: Decision,
        handler: (payload, event) =>
          Effect.sync(() => {
            trusted(event);
            return runtime.approvals.decide(payload.id, payload.approve);
          }),
      }),
    );
    return { runtime, workspaces };
  },
);
