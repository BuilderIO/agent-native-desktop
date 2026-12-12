import { describe, expect, it } from "vite-plus/test";
import {
  createWorkspacePreferences,
  WORKSPACE_PREFERENCES_KEY,
  appPinKey,
} from "./connectedWorkspaces";
import {
  connectedWorkspaceId,
  DESKTOP_WORKSPACES,
  resolveWorkspaceApps,
  DESKTOP_ORIGIN_ALLOWLIST,
  type ConnectedWorkspace,
} from "./appProfile";
import { LAYOUT_PREFERENCES_KEY } from "./layoutPreferences";

function storage() {
  const items = new Map<string, string>();
  return {
    getItem: (key: string) => items.get(key) ?? null,
    setItem: (key: string, value: string) => {
      items.set(key, value);
    },
    removeItem: (key: string) => {
      items.delete(key);
    },
  };
}
const origin = "https://workspace.example";
const workspace: ConnectedWorkspace = {
  origin,
  workspaceId: connectedWorkspaceId(origin),
  displayName: "Team",
  apps: [
    {
      appId: "mail-2",
      catalogId: "mail-2",
      displayName: "Mail",
      origin,
      startPath: "/mail-2",
      capabilities: ["preview"],
      source: "workspace-app",
    },
  ],
};
const entry = resolveWorkspaceApps([workspace], { origins: [origin] }).entries[0]!;

describe("workspace preferences", () => {
  it("round-trips connected catalogs and cross-workspace pins through durable layout preferences", () => {
    const disk = storage();
    const first = createWorkspacePreferences(disk);
    first.connectWorkspace(workspace);
    const labsEntry = resolveWorkspaceApps(DESKTOP_WORKSPACES, DESKTOP_ORIGIN_ALLOWLIST)
      .entries[0]!;
    first.togglePinnedApp(entry);
    first.togglePinnedApp(labsEntry);
    const localEntry = {
      workspaceId: "local",
      appId: "local-app",
      url: "http://127.0.0.1:4567/app",
    };
    first.togglePinnedApp(localEntry);
    const restarted = createWorkspacePreferences(disk);
    expect(restarted.getConnectedWorkspaces()).toEqual([workspace]);
    expect(restarted.getPinnedAppKeys()).toEqual([
      appPinKey(entry),
      appPinKey(labsEntry),
      appPinKey(localEntry),
    ]);
    expect(appPinKey(entry)).toBe(JSON.stringify([origin, "mail-2"]));
    expect(disk.getItem(WORKSPACE_PREFERENCES_KEY)).toBeNull();
    expect(
      JSON.parse(disk.getItem(LAYOUT_PREFERENCES_KEY)!).entries[WORKSPACE_PREFERENCES_KEY],
    ).toBeDefined();
    restarted.togglePinnedApp(entry);
    expect(createWorkspacePreferences(disk).getPinnedAppKeys()).toEqual([
      appPinKey(labsEntry),
      appPinKey(localEntry),
    ]);
  });

  it("rejects duplicates and the built-in workspace, and removal drops its catalog and pins", () => {
    const disk = storage();
    const prefs = createWorkspacePreferences(disk);
    prefs.connectWorkspace(workspace);
    prefs.togglePinnedApp(entry);
    expect(() => prefs.connectWorkspace(workspace)).toThrow("workspace-already-connected");
    expect(() =>
      prefs.connectWorkspace({ ...workspace, origin: "https://labs.agent-native.com" }),
    ).toThrow("workspace-is-labs");
    prefs.removeConnectedWorkspace(origin);
    const restarted = createWorkspacePreferences(disk);
    expect(restarted.getConnectedWorkspaces()).toEqual([]);
    expect(restarted.getPinnedAppKeys()).toEqual([]);
  });

  it("undoes a disconnect at the workspace's old index with its pins in their old order", () => {
    const secondOrigin = "https://second.example";
    const second: ConnectedWorkspace = {
      ...workspace,
      origin: secondOrigin,
      workspaceId: connectedWorkspaceId(secondOrigin),
      displayName: "Second",
      apps: workspace.apps.map((app) => ({ ...app, origin: secondOrigin })),
    };
    const labsEntry = resolveWorkspaceApps(DESKTOP_WORKSPACES, DESKTOP_ORIGIN_ALLOWLIST)
      .entries[0]!;
    const disk = storage();
    const prefs = createWorkspacePreferences(disk);
    prefs.connectWorkspace(workspace);
    prefs.connectWorkspace(second);
    prefs.togglePinnedApp(entry);
    prefs.togglePinnedApp(labsEntry);
    const before = prefs.getPinnedAppKeys();
    prefs.removeConnectedWorkspace(origin);
    expect(prefs.getPinnedAppKeys()).toEqual([appPinKey(labsEntry)]);

    prefs.restoreConnectedWorkspace(workspace, 0, before);
    expect(prefs.getConnectedWorkspaces().map((candidate) => candidate.origin)).toEqual([
      origin,
      secondOrigin,
    ]);
    expect(prefs.getPinnedAppKeys()).toEqual(before);
    expect(() => prefs.restoreConnectedWorkspace(workspace, 0, before)).toThrow(
      "workspace-already-connected",
    );
    expect(createWorkspacePreferences(disk).getConnectedWorkspaces()[0]).toEqual(workspace);
  });

  it("restores only validated origins and app paths from saved data", () => {
    const disk = storage();
    disk.setItem(
      WORKSPACE_PREFERENCES_KEY,
      JSON.stringify({
        version: 1,
        workspaces: [
          workspace,
          { ...workspace, origin: "https://labs.agent-native.com" },
          { ...workspace, origin: "javascript:alert(1)" },
          {
            ...workspace,
            origin: "https://other.example",
            apps: [
              { ...workspace.apps[0], origin: "https://evil.example", startPath: "//evil.example" },
            ],
          },
        ],
        pins: [appPinKey(entry), JSON.stringify(["https://evil.example", "mail-2"])],
      }),
    );
    const prefs = createWorkspacePreferences(disk);
    expect(prefs.getConnectedWorkspaces()).toEqual([workspace]);
    expect(prefs.getPinnedAppKeys()).toEqual([appPinKey(entry)]);
    disk.setItem(LAYOUT_PREFERENCES_KEY, "broken");
    expect(createWorkspacePreferences(disk).getConnectedWorkspaces()).toEqual([]);
  });
});
