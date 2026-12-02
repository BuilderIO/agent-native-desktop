import { describe, expect, it, vi } from "vite-plus/test";

import { splitPinnedWorkspaceApps, type WorkspaceAppGroup } from "./mobileApps";

vi.mock("expo-device", () => ({ isDevice: false }));
vi.mock("react-native", () => ({ Platform: { OS: "ios" } }));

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

it.each([true, false])(
  "gates the configured Mail and Calendar QA origins on development mode (%s)",
  async (dev) => {
    vi.stubGlobal("__DEV__", dev);
    vi.stubEnv("EXPO_PUBLIC_IOS_QA_MAIL_URL", "http://127.0.0.1:18111");
    vi.stubEnv("EXPO_PUBLIC_IOS_QA_CALENDAR_URL", "http://127.0.0.1:18112");
    vi.resetModules();
    try {
      const { phoneApps } = await import("./mobileApps");
      expect(phoneApps.find(({ app }) => app === "mail")?.baseUrl).toBe(
        dev ? "http://127.0.0.1:18111/" : "https://labs.agent-native.com/mail-2",
      );
      expect(phoneApps.find(({ app }) => app === "calendar")?.baseUrl).toBe(
        dev ? "http://127.0.0.1:18112/" : "https://labs.agent-native.com/calendar-2",
      );
      expect(phoneApps.find(({ app }) => app === "tasks")?.baseUrl).toBe(
        "https://labs.agent-native.com/tasks-2",
      );
    } finally {
      vi.unstubAllEnvs();
      vi.unstubAllGlobals();
      vi.resetModules();
    }
  },
);
