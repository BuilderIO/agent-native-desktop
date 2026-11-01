import type { Connection, Metadata, Result, Snapshot } from "./workspaceCatalog.ts";
import type { WorkspaceBridge } from "./workspaceCatalog.ts";
export interface PreloadWorkspaceTransport {
  invoke(channel: string, ...args: unknown[]): Promise<unknown>;
  onChanged(listener: () => void): () => void;
}
// Main owns these channels and validates each request; no renderer identity is transmitted.
export function createWorkspaceBridge(transport: PreloadWorkspaceTransport): WorkspaceBridge {
  return {
    async addLocal() {
      return (await transport.invoke("desktop:workspace-add-local")) as
        | "ok"
        | "cancelled"
        | "unavailable";
    },
    async retryLocal() {
      await transport.invoke("desktop:workspace-retry-local");
    },
    async list() {
      return (await transport.invoke("desktop:workspace-list")) as readonly Metadata[];
    },
    async snapshot(connection: Connection) {
      return (await transport.invoke("desktop:workspace-snapshot", connection)) as Snapshot;
    },
    async select(connection: Connection, appId: string | null) {
      return (await transport.invoke("desktop:workspace-select", {
        connection,
        appId,
      })) as Result<undefined>;
    },
    subscribe(listener) {
      return transport.onChanged(listener);
    },
  };
}
