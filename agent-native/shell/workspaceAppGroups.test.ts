import { describe, expect, it } from "vite-plus/test";

import {
  LABS_ORIGIN,
  LABS_WORKSPACE_ID,
  connectedWorkspaceId,
  type ConnectedWorkspace,
  type ShellAppEntry,
} from "./appProfile";
import { appPinKey } from "./connectedWorkspaces";
import {
  PINNED_GROUP_ID,
  clearWorkspaceSettingsTarget,
  groupWorkspaceApps,
  openWorkspaceSettings,
  setWorkspaceSettingsHandler,
  summarizeWorkspaces,
} from "./workspaceAppGroups";

const BUILDER = "https://builder.example";
const ACME = "https://acme.example";

const app = (workspaceId: string, workspaceName: string, origin: string, appId: string) =>
  ({
    workspaceId,
    workspaceName,
    appId,
    displayName: appId,
    source: "workspace-app",
    capabilities: ["preview"],
    profileId: `${workspaceId}-${appId}`,
    url: `${origin}/${appId}`,
  }) satisfies ShellAppEntry;

const connected = (origin: string, displayName: string): ConnectedWorkspace => ({
  origin,
  workspaceId: connectedWorkspaceId(origin),
  displayName,
  apps: [],
});

const builder = connected(BUILDER, "Builder.io");
const acme = connected(ACME, "Acme");
const labs = ["design", "analytics", "mail", "brain"].map((id) =>
  app(LABS_WORKSPACE_ID, "Labs", LABS_ORIGIN, id),
);
const builderApps = ["content", "plans", "forms"].map((id) =>
  app(builder.workspaceId, "Builder.io", BUILDER, id),
);
const local = app("local-ws", "My Mac", "http://127.0.0.1:4100", "notes");
const ids = (entries: readonly ShellAppEntry[]) => entries.map((entry) => entry.appId);

describe("groupWorkspaceApps", () => {
  it("puts Pinned first in pin order and keeps workspaces in connection order", () => {
    // Entries arrive pinned-first, so a pinned Builder app comes before every Labs app.
    const pins = [appPinKey(builderApps[0]!), appPinKey(labs[2]!), appPinKey(labs[0]!)];
    const entries = [
      builderApps[0]!,
      labs[2]!,
      labs[0]!,
      labs[1]!,
      labs[3]!,
      ...builderApps.slice(1),
    ];
    const groups = groupWorkspaceApps(entries, pins, [builder, acme]);

    expect(groups.map((group) => group.id)).toEqual([
      PINNED_GROUP_ID,
      LABS_WORKSPACE_ID,
      builder.workspaceId,
      acme.workspaceId,
    ]);
    expect(ids(groups[0]!.entries)).toEqual(["content", "mail", "design"]);
    expect(ids(groups[1]!.entries)).toEqual(["analytics", "brain"]);
    expect(ids(groups[2]!.entries)).toEqual(["plans", "forms"]);
    expect(groups[3]!.entries).toEqual([]);
    expect(groups[1]!.workspace?.appCount).toBe(4);
    expect(groups[2]!.workspace).toMatchObject({ address: "builder.example", appCount: 3 });
  });

  it("drops Pinned when nothing is pinned and ignores pins of disconnected workspaces", () => {
    const stale = JSON.stringify(["https://gone.example", "mail"]);
    const groups = groupWorkspaceApps([...labs, ...builderApps], [stale], [builder]);
    expect(groups.map((group) => group.id)).toEqual([LABS_WORKSPACE_ID, builder.workspaceId]);
    expect(ids(groups[0]!.entries)).toEqual(["design", "analytics", "mail", "brain"]);
  });
});

describe("summarizeWorkspaces", () => {
  it("lists Labs, hosted workspaces, then local ones, with their kinds", () => {
    expect(
      summarizeWorkspaces([local, ...labs, ...builderApps], [builder]).map((workspace) => [
        workspace.name,
        workspace.kind,
        workspace.address,
        workspace.appCount,
      ]),
    ).toEqual([
      ["Labs", "labs", "labs.agent-native.com", 4],
      ["Builder.io", "hosted", "builder.example", 3],
      ["My Mac", "local", "127.0.0.1:4100", 1],
    ]);
  });
});

describe("openWorkspaceSettings", () => {
  it("runs the host's handler once per call", () => {
    let opened = 0;
    setWorkspaceSettingsHandler(() => {
      opened += 1;
    });
    openWorkspaceSettings(builder.workspaceId);
    openWorkspaceSettings();
    setWorkspaceSettingsHandler(null);
    openWorkspaceSettings(builder.workspaceId);
    clearWorkspaceSettingsTarget();
    expect(opened).toBe(2);
  });
});
