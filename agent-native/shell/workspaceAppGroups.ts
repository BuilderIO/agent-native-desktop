import { useSyncExternalStore } from "react";

import {
  LABS_ORIGIN,
  LABS_WORKSPACE_ID,
  type ConnectedWorkspace,
  type ShellAppEntry,
} from "./appProfile";
import {
  appPinKey,
  getConnectedWorkspaces,
  getPinnedAppKeys,
  subscribeWorkspacePreferences,
} from "./connectedWorkspaces";
import { useInstalledWorkspaceAppEntries, useWorkspaceAppEntries } from "./useWorkspaceAppEntries";

export type WorkspaceKind = "labs" | "hosted" | "local";

export interface WorkspaceSummary {
  readonly workspaceId: string;
  readonly name: string;
  /** Host shown under the name, e.g. `builder.agent-native.com`. */
  readonly address: string;
  /** Set for hosted workspaces, the only kind that can be disconnected. */
  readonly origin: string | null;
  readonly kind: WorkspaceKind;
  /** Every app the workspace serves, pinned ones included. */
  readonly appCount: number;
}

export interface WorkspaceAppGroup {
  /** `"pinned"` or the workspace id. */
  readonly id: string;
  readonly workspace: WorkspaceSummary | null;
  /** In pin order for Pinned, catalogue order minus pinned apps for a workspace. */
  readonly entries: readonly ShellAppEntry[];
}

export const PINNED_GROUP_ID = "pinned";

const hostOf = (url: string) => {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
};

/**
 * Labs, then connected workspaces in connection order, then local ones in the order they appear.
 * A connected workspace with no apps still gets a row.
 */
export function summarizeWorkspaces(
  entries: readonly ShellAppEntry[],
  connected: readonly ConnectedWorkspace[],
  builtInName?: string,
): WorkspaceSummary[] {
  const counts = new Map<string, number>();
  const names = new Map<string, string>();
  const urls = new Map<string, string>();
  for (const entry of entries) {
    counts.set(entry.workspaceId, (counts.get(entry.workspaceId) ?? 0) + 1);
    if (!names.has(entry.workspaceId)) names.set(entry.workspaceId, entry.workspaceName);
    if (!urls.has(entry.workspaceId)) urls.set(entry.workspaceId, entry.url);
  }
  const hosted = new Set(connected.map((workspace) => workspace.workspaceId));
  const summaries: WorkspaceSummary[] = [];
  if (counts.has(LABS_WORKSPACE_ID))
    summaries.push({
      workspaceId: LABS_WORKSPACE_ID,
      name: builtInName ?? names.get(LABS_WORKSPACE_ID)!,
      address: hostOf(LABS_ORIGIN),
      origin: null,
      kind: "labs",
      appCount: counts.get(LABS_WORKSPACE_ID)!,
    });
  for (const workspace of connected)
    summaries.push({
      workspaceId: workspace.workspaceId,
      name: workspace.displayName,
      address: hostOf(workspace.origin),
      origin: workspace.origin,
      kind: "hosted",
      appCount: counts.get(workspace.workspaceId) ?? 0,
    });
  for (const [workspaceId, count] of counts) {
    if (workspaceId === LABS_WORKSPACE_ID || hosted.has(workspaceId)) continue;
    summaries.push({
      workspaceId,
      name: names.get(workspaceId)!,
      address: hostOf(urls.get(workspaceId)!),
      origin: null,
      kind: "local",
      appCount: count,
    });
  }
  return summaries;
}

/**
 * The sidebar, rail and home grid order: Pinned (only when something is pinned, in pin order),
 * then every workspace with its pinned apps left out. Unpinning returns an app to its catalogue
 * position. Pins whose workspace is gone match no entry, so they drop out on their own.
 */
export function groupWorkspaceApps(
  entries: readonly ShellAppEntry[],
  pins: readonly string[],
  connected: readonly ConnectedWorkspace[],
  builtInName?: string,
): WorkspaceAppGroup[] {
  const pinIndex = new Map(pins.map((key, index) => [key, index]));
  const pinned: { entry: ShellAppEntry; index: number }[] = [];
  const byWorkspace = new Map<string, ShellAppEntry[]>();
  for (const entry of entries) {
    const index = pinIndex.get(appPinKey(entry));
    if (index !== undefined) {
      pinned.push({ entry, index });
      continue;
    }
    const list = byWorkspace.get(entry.workspaceId);
    if (list) list.push(entry);
    else byWorkspace.set(entry.workspaceId, [entry]);
  }
  const groups: WorkspaceAppGroup[] = [];
  if (pinned.length)
    groups.push({
      id: PINNED_GROUP_ID,
      workspace: null,
      entries: pinned.toSorted((a, b) => a.index - b.index).map(({ entry }) => entry),
    });
  for (const workspace of summarizeWorkspaces(entries, connected, builtInName))
    groups.push({
      id: workspace.workspaceId,
      workspace,
      entries: byWorkspace.get(workspace.workspaceId) ?? [],
    });
  return groups;
}

const readPins = getPinnedAppKeys;
const readConnected = getConnectedWorkspaces;

export function useWorkspaceAppGroups(
  builtInName?: string,
  include?: (entry: ShellAppEntry) => boolean,
): WorkspaceAppGroup[] {
  const entries = useWorkspaceAppEntries();
  const pins = useSyncExternalStore(subscribeWorkspacePreferences, readPins, readPins);
  const connected = useSyncExternalStore(
    subscribeWorkspacePreferences,
    readConnected,
    readConnected,
  );
  return groupWorkspaceApps(
    include ? entries.filter(include) : entries,
    pins,
    connected,
    builtInName,
  );
}

export function useWorkspaceSummaries(builtInName?: string): WorkspaceSummary[] {
  const entries = useInstalledWorkspaceAppEntries();
  const connected = useSyncExternalStore(
    subscribeWorkspacePreferences,
    readConnected,
    readConnected,
  );
  return summarizeWorkspaces(entries, connected, builtInName);
}

let workspaceSettingsHandler: (() => void) | null = null;
let workspaceSettingsTarget: string | null = null;
const targetListeners = new Set<() => void>();

/** The host wires how Settings › Connections opens (a route change, on desktop). */
export function setWorkspaceSettingsHandler(handler: (() => void) | null): void {
  workspaceSettingsHandler = handler;
}

/**
 * Opens Settings › Connections and scrolls the Workspaces card to `workspaceId` when given. The
 * sidebar's workspace gear, the home grid's gear and the Apps menu's "Manage workspaces" share it.
 */
export function openWorkspaceSettings(workspaceId: string | null = null): void {
  workspaceSettingsTarget = workspaceId;
  for (const listener of targetListeners) listener();
  workspaceSettingsHandler?.();
}

export function useWorkspaceSettingsTarget(): string | null {
  return useSyncExternalStore(
    (listener) => {
      targetListeners.add(listener);
      return () => {
        targetListeners.delete(listener);
      };
    },
    () => workspaceSettingsTarget,
    () => null,
  );
}

/** Called once the card has scrolled to the target, so a later visit starts at the top. */
export function clearWorkspaceSettingsTarget(): void {
  if (workspaceSettingsTarget === null) return;
  workspaceSettingsTarget = null;
  for (const listener of targetListeners) listener();
}
