import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as DesktopIpc from "../DesktopIpc.ts";

const WORKSPACE_LIST = "desktop:workspace-list";
const WORKSPACE_SNAPSHOT = "desktop:workspace-snapshot";
const WORKSPACE_SELECT = "desktop:workspace-select";
const WORKSPACE_CHANGED = "desktop:workspace-changed";
const Connection = Schema.Struct({
  authority: Schema.String,
  workspaceId: Schema.String,
  kind: Schema.Literals(["hosted", "local-private"]),
});
const Metadata = Schema.Struct({ connection: Connection, label: Schema.String });
const Failure = Schema.Literals([
  "unavailable",
  "unsupported",
  "unreadable",
  "unauthenticated",
  "revoked",
]);
const Snapshot = Schema.Struct({
  status: Schema.Union([Failure, Schema.Literals(["loading", "ok"])]),
  apps: Schema.Array(
    Schema.Struct({
      id: Schema.String,
      path: Schema.String,
      url: Schema.String,
      name: Schema.optional(Schema.String),
      icon: Schema.optional(Schema.String),
      profileId: Schema.optional(Schema.String),
    }),
  ),
  selected: Schema.NullOr(Schema.String),
});
const SelectResult = Schema.Union([
  Schema.Struct({ status: Schema.Literal("ok"), value: Schema.Undefined }),
  Schema.Struct({ status: Failure }),
]);
export type WorkspaceConnection = typeof Connection.Type;
export type WorkspaceSelectPayload = { connection: WorkspaceConnection; appId: string | null };
export type WorkspaceSnapshot = typeof Snapshot.Type;
export type WorkspaceSelectResult = typeof SelectResult.Type;

export interface WorkspaceService {
  list(): readonly (typeof Metadata.Type)[];
  snapshot(connection: WorkspaceConnection): WorkspaceSnapshot;
  select(connection: WorkspaceConnection, appId: string | null): Promise<WorkspaceSelectResult>;
  subscribe(listener: () => void): () => void;
}
export interface WorkspaceMainWindow {
  isDestroyed(): boolean;
  webContents: {
    id: number;
    mainFrame: Electron.WebFrameMain;
    isDestroyed(): boolean;
    send(channel: string): void;
  };
}
export const installWorkspaceIpc = Effect.fn("desktop.ipc.installWorkspaces")(function* (
  service: WorkspaceService,
  getWindow: () => WorkspaceMainWindow | null,
) {
  const ipc = yield* DesktopIpc.DesktopIpc;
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
      throw new Error("Untrusted workspace IPC sender");
  };
  yield* ipc.handle(
    DesktopIpc.makeIpcMethod({
      channel: WORKSPACE_LIST,
      payload: Schema.Void,
      result: Schema.Array(Metadata),
      handler: (_input, event) =>
        Effect.sync(() => {
          trusted(event);
          return service.list();
        }),
    }),
  );
  yield* ipc.handle(
    DesktopIpc.makeIpcMethod({
      channel: WORKSPACE_SNAPSHOT,
      payload: Connection,
      result: Snapshot,
      handler: (connection, event) =>
        Effect.sync(() => {
          trusted(event);
          return service.snapshot(connection);
        }),
    }),
  );
  yield* ipc.handle(
    DesktopIpc.makeIpcMethod({
      channel: WORKSPACE_SELECT,
      payload: Schema.Struct({ connection: Connection, appId: Schema.NullOr(Schema.String) }),
      result: SelectResult,
      handler: (input, event) =>
        Effect.promise(() => {
          trusted(event);
          return service.select(input.connection, input.appId);
        }),
    }),
  );
  yield* Effect.acquireRelease(
    Effect.sync(() =>
      service.subscribe(() => {
        const window = getWindow();
        if (window && !window.isDestroyed() && !window.webContents.isDestroyed())
          window.webContents.send(WORKSPACE_CHANGED);
      }),
    ),
    (unsubscribe) => Effect.sync(unsubscribe),
  );
});
