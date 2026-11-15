import { useSyncExternalStore } from "react";
import { observeCatalog, type WorkspaceBridge } from "./workspaceCatalog";
import {
  DESKTOP_WORKSPACES,
  DESKTOP_ORIGIN_ALLOWLIST,
  resolveWorkspaceApps,
  type ShellAppEntry,
} from "./appProfile";

const defaults = resolveWorkspaceApps(DESKTOP_WORKSPACES, DESKTOP_ORIGIN_ALLOWLIST).entries;
let entries: readonly ShellAppEntry[] = defaults;
const listeners = new Set<() => void>();
let stop: (() => void) | undefined;
export function workspaceAppEntries(): readonly ShellAppEntry[] {
  return entries;
}
export function subscribeWorkspaceApps(listener: () => void): () => void {
  listeners.add(listener);
  const bridge = (
    globalThis as typeof globalThis & { desktopBridge?: { workspaces?: WorkspaceBridge } }
  ).desktopBridge?.workspaces;
  if (!stop && bridge)
    stop = observeCatalog(bridge, (state) => {
      const local: ShellAppEntry[] = [];
      if (state.status === "ok")
        for (const row of state.rows) {
          if (
            row.metadata.connection.kind !== "local-private" ||
            (row.snapshot.status !== "ok" && row.snapshot.status !== "loading")
          )
            continue;
          for (const app of row.snapshot.apps) {
            if (!app.profileId) continue;
            local.push({
              workspaceId: row.metadata.connection.workspaceId,
              workspaceName: row.metadata.label,
              appId: app.id,
              displayName: app.name ?? app.id,
              source: "workspace-app",
              capabilities: ["preview"],
              profileId: app.profileId,
              url: app.url,
              ...(app.icon ? { icon: app.icon } : {}),
            });
          }
        }
      entries = [...defaults, ...local];
      for (const notify of listeners) notify();
    });
  return () => {
    listeners.delete(listener);
    if (!listeners.size) {
      stop?.();
      stop = undefined;
    }
  };
}
export function useWorkspaceAppEntries(): readonly ShellAppEntry[] {
  return useSyncExternalStore(subscribeWorkspaceApps, workspaceAppEntries, () => defaults);
}
