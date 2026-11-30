import { describe, expect, it } from "vite-plus/test";

import { splitPinnedWorkspaceApps, type WorkspaceAppGroup } from "./mobileApps";

const app = (id: string) => ({
  app: id,
  name: id,
  baseUrl: `https://example.com/${id}`,
  ready: true,
});

const groups: ReadonlyArray<WorkspaceAppGroup> = [
  {
    workspaceId: "labs",
    workspaceName: "Labs",
    isLabs: true,
    apps: [app("mail"), app("tasks")],
  },
  {
    workspaceId: "connected",
    workspaceName: "Connected",
    isLabs: false,
    apps: [app("crm"), app("calendar")],
  },
];

describe("splitPinnedWorkspaceApps", () => {
  it("returns pinned apps first in pin order and leaves only unpinned apps in their groups", () => {
    const result = splitPinnedWorkspaceApps(groups, ["calendar", "mail"]);
    expect(result.pinnedApps.map((item) => item.app)).toEqual(["calendar", "mail"]);
    expect(
      result.groups.map((group) => [group.workspaceId, group.apps.map((item) => item.app)]),
    ).toEqual([
      ["labs", ["tasks"]],
      ["connected", ["crm"]],
    ]);
  });
});
