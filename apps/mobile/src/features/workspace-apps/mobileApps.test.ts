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
  it("keeps disconnect available without listing unsupported or already pinned apps", () => {
    const connected = { ...groups[1]!, origin: "https://example.com" };
    const apps = visibleLauncherApps(connected.apps, { preview: true });
    const result = splitPinnedWorkspaceApps([{ ...connected, apps }], ["crm", "calendar"], true);
    expect(result.pinnedApps.map((item) => item.app)).toEqual(["calendar"]);
    expect(result.groups).toEqual([{ ...connected, apps: [] }]);
  });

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

it("limits the preview to enabled native surfaces and supported workspace apps", () => {
  const apps = [
    LOCAL_BROWSER_APP,
    app("browser"),
    app("t3"),
    app("dispatch"),
    app("connected:dispatch"),
    app("unknown"),
    { ...app("mail"), ready: false },
    { ...app("mail"), catalogId: "other" },
    app("mail"),
    { ...app("connected:calendar-2"), catalogId: "calendar-2" },
    app("connected:desktop-only"),
  ];
  const visible = (browserEnabled: boolean) =>
    visibleLauncherApps(apps, { preview: true, browserEnabled }).map((item) => item.app);
  expect(visible(true)).toEqual(["browser", "mail", "connected:calendar-2"]);
  expect(visible(false)).toEqual(["mail", "connected:calendar-2"]);
  expect(visibleLauncherApps([app("unknown")], { preview: false })).toEqual([app("unknown")]);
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
