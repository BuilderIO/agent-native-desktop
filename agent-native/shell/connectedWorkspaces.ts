import {
  desktopWorkspaces,
  LABS_ORIGIN,
  setConnectedDesktopWorkspaces,
  validatedConnectedWorkspace,
  type ConnectedWorkspace,
  type ShellAppEntry,
} from "./appProfile";
import { createLayoutStorage, layoutStorage } from "./layoutPreferences";

export const WORKSPACE_PREFERENCES_KEY = "agent-native:workspace-preferences:v1";
type PreferencesStorage = Pick<Storage, "getItem" | "setItem" | "removeItem">;

export function appPinKey(entry: Pick<ShellAppEntry, "workspaceId" | "appId" | "url">): string {
  const workspace = desktopWorkspaces(true).find(
    (candidate) => candidate.workspaceId === entry.workspaceId,
  );
  const origin = workspace?.apps[0]?.origin ?? new URL(entry.url).origin;
  return JSON.stringify([origin, entry.appId]);
}

function isLocalPinOrigin(origin: string): boolean {
  try {
    const url = new URL(origin);
    return (
      url.origin === origin &&
      url.protocol === "http:" &&
      ["127.0.0.1", "[::1]", "localhost"].includes(url.hostname)
    );
  } catch {
    return false;
  }
}

export function createWorkspacePreferences(storage: PreferencesStorage) {
  const persisted = createLayoutStorage(storage);
  let workspaces: readonly ConnectedWorkspace[] = [];
  let pins: readonly string[] = [];
  const listeners = new Set<() => void>();
  try {
    const raw = persisted.getItem(WORKSPACE_PREFERENCES_KEY);
    const saved: unknown = raw ? JSON.parse(raw) : null;
    if (saved && typeof saved === "object" && "version" in saved && saved.version === 1) {
      const record = saved as { workspaces?: unknown; pins?: unknown };
      if (Array.isArray(record.workspaces)) {
        const origins = new Set<string>();
        workspaces = record.workspaces.flatMap((value) => {
          const workspace = validatedConnectedWorkspace(value);
          if (!workspace || origins.has(workspace.origin)) return [];
          origins.add(workspace.origin);
          return [workspace];
        });
      }
      if (Array.isArray(record.pins)) {
        const allowed = new Set([LABS_ORIGIN, ...workspaces.map((workspace) => workspace.origin)]);
        pins = [
          ...new Set(
            record.pins.filter((value): value is string => {
              if (typeof value !== "string") return false;
              try {
                const pair: unknown = JSON.parse(value);
                return (
                  Array.isArray(pair) &&
                  pair.length === 2 &&
                  typeof pair[0] === "string" &&
                  (allowed.has(pair[0]) || isLocalPinOrigin(pair[0])) &&
                  typeof pair[1] === "string" &&
                  pair[1].length > 0 &&
                  pair[1].length <= 256
                );
              } catch {
                return false;
              }
            }),
          ),
        ];
      }
    }
  } catch {
    // Invalid preferences restore an empty connected-workspace list.
  }
  const save = () => {
    persisted.setItem(WORKSPACE_PREFERENCES_KEY, JSON.stringify({ version: 1, workspaces, pins }));
    for (const listener of listeners) listener();
  };
  return {
    getConnectedWorkspaces: () => workspaces,
    getPinnedAppKeys: () => pins,
    subscribeWorkspacePreferences: (listener: () => void) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    connectWorkspace: (workspace: ConnectedWorkspace) => {
      if (workspace.origin === LABS_ORIGIN) throw new Error("workspace-is-labs");
      if (workspaces.some((candidate) => candidate.origin === workspace.origin))
        throw new Error("workspace-already-connected");
      const valid = validatedConnectedWorkspace(workspace);
      if (!valid) throw new Error("invalid-workspace");
      workspaces = [...workspaces, valid];
      save();
    },
    updateConnectedWorkspace: (workspace: ConnectedWorkspace) => {
      const valid = validatedConnectedWorkspace(workspace);
      if (!valid || !workspaces.some((candidate) => candidate.origin === valid.origin))
        throw new Error("workspace-not-connected");
      workspaces = workspaces.map((candidate) =>
        candidate.origin === valid.origin ? valid : candidate,
      );
      save();
    },
    removeConnectedWorkspace: (origin: string) => {
      workspaces = workspaces.filter((workspace) => workspace.origin !== origin);
      pins = pins.filter((key) => (JSON.parse(key) as [string, string])[0] !== origin);
      save();
    },
    /** Undo for a disconnect: back at its old index, with the pins it had, in their old order. */
    restoreConnectedWorkspace: (
      workspace: ConnectedWorkspace,
      index: number,
      previousPins: readonly string[],
    ) => {
      const valid = validatedConnectedWorkspace(workspace);
      if (!valid) throw new Error("invalid-workspace");
      if (workspaces.some((candidate) => candidate.origin === valid.origin))
        throw new Error("workspace-already-connected");
      workspaces = [...workspaces.slice(0, index), valid, ...workspaces.slice(index)];
      const originOf = (key: string) => (JSON.parse(key) as [string, string])[0];
      pins = [
        ...previousPins.filter((key) => pins.includes(key) || originOf(key) === valid.origin),
        ...pins.filter((key) => !previousPins.includes(key)),
      ];
      save();
    },
    togglePinnedApp: (entry: Pick<ShellAppEntry, "workspaceId" | "appId" | "url">) => {
      const key = appPinKey(entry);
      pins = pins.includes(key) ? pins.filter((pin) => pin !== key) : [...pins, key];
      save();
    },
    setPinnedApps: (
      entries: ReadonlyArray<Pick<ShellAppEntry, "workspaceId" | "appId" | "url">>,
    ) => {
      const next = [...new Set(entries.map((entry) => appPinKey(entry)))];
      pins = next;
      save();
    },
  };
}

const preferences = createWorkspacePreferences(layoutStorage);
const syncDesktopWorkspaces = () =>
  setConnectedDesktopWorkspaces(preferences.getConnectedWorkspaces());
syncDesktopWorkspaces();
preferences.subscribeWorkspacePreferences(syncDesktopWorkspaces);
export const {
  getConnectedWorkspaces,
  getPinnedAppKeys,
  connectWorkspace,
  updateConnectedWorkspace,
  removeConnectedWorkspace,
  restoreConnectedWorkspace,
  togglePinnedApp,
  setPinnedApps,
  subscribeWorkspacePreferences,
} = preferences;
export const subscribeConnectedWorkspaces = subscribeWorkspacePreferences;
