import { describe, expect, it, vi } from "vite-plus/test";

import {
  LOCAL_BROWSER_APP,
  splitPinnedWorkspaceApps,
  visibleLauncherApps,
  type WorkspaceAppGroup,
} from "./mobileApps";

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

it("hides Browser and both local and connected Dispatch entries from the launcher", () => {
  expect(
    visibleLauncherApps([
      LOCAL_BROWSER_APP,
      app("dispatch"),
      app("connected:dispatch"),
      app("mail"),
    ]).map((item) => item.app),
  ).toEqual(["mail"]);
  expect(LOCAL_BROWSER_APP.name).toBe("Browser");
});

it("applies the QA loopback origins only after simulator startup configures the catalog", async () => {
  vi.resetModules();
  const { configureSimulatorQaCatalog, getPhoneApps } = await import("./mobileApps");
  const appUrl = (id: string) => getPhoneApps().find(({ app }) => app === id)?.baseUrl;
  expect(appUrl("mail")).toBe("https://labs.agent-native.com/mail-2");
  expect(() => configureSimulatorQaCatalog("https://example.test:18111", undefined)).toThrow(
    /loopback/,
  );
  configureSimulatorQaCatalog("http://127.0.0.1:18111", "http://127.0.0.1:18112");
  expect(appUrl("mail")).toBe("http://127.0.0.1:18111/");
  expect(appUrl("calendar")).toBe("http://127.0.0.1:18112/");
  expect(appUrl("tasks")).toBe("https://labs.agent-native.com/tasks-2");
  vi.resetModules();
});
