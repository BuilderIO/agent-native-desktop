import { DESKTOP_WORKSPACES } from "./appProfile";
import { expect, it, vi } from "vite-plus/test";
import { parseDispatchCatalog, setDesktopCatalog, workspaceRpcAppId } from "./appProfile";
import {
  applyDispatchCatalog,
  filterSmokeWorkspaceApps,
  filterObservedWorkspaceApps,
  currentCatalogRows,
  currentWorkspaceCatalogInput,
  setWorkspaceAppUrlOverrides,
  workspaceAppCatalogEntries,
  workspaceAppEntries,
  workspaceAppLinkEntries,
  workspaceAppEntryFor,
} from "./useWorkspaceAppEntries";
import { setPinnedApps } from "./connectedWorkspaces";

it("hides every app without a validated smoke override and rewrites the retained URL", () => {
  const [mail] = workspaceAppEntries();
  expect(mail).toBeDefined();
  const entries = [mail!, { ...mail!, appId: "unlisted-app", profileId: "unlisted" }];
  expect(
    filterSmokeWorkspaceApps(
      entries,
      { [workspaceRpcAppId(mail!)]: "http://127.0.0.1:3040/" },
      true,
    ),
  ).toEqual([{ ...mail!, url: "http://127.0.0.1:3040/" }]);
});

it("filters newly observed catalogue entries under smoke overrides", () => {
  const [mail] = workspaceAppEntries();
  const [calendar] = workspaceAppEntries().filter((entry) => entry.appId === "calendar");
  expect(mail).toBeDefined();
  expect(calendar).toBeDefined();
  expect(
    filterObservedWorkspaceApps(
      [mail!, calendar!],
      { [workspaceRpcAppId(mail!)]: "http://127.0.0.1:4885" },
      true,
    ),
  ).toEqual([{ ...mail!, url: "http://127.0.0.1:4885" }]);
});

it("hides retired Labs tiles for everyone without breaking authorized links", () => {
  try {
    const apps = [
      { path: "/mail-2", name: "Mail" },
      { path: "/analytics-2", name: "Analytics" },
      { path: "/meeting-notes-2", name: "Meetings" },
      { path: "/voice-2", name: "Dictation" },
      { path: "/forms-2", name: "Forms" },
      { path: "/crm-2", name: "CRM" },
      { path: "/merge-2", name: "Merge" },
    ];
    applyDispatchCatalog({ apps, builder: true });
    expect(workspaceAppEntries().map((entry) => entry.appId)).toEqual(["mail", "merge"]);
    expect(workspaceAppLinkEntries().some((entry) => entry.appId === "analytics")).toBe(true);
    expect(currentWorkspaceCatalogInput().sessionPanePaths).toEqual([
      "/analytics-2",
      "/meeting-notes-2",
      "/voice-2",
    ]);
    expect(currentCatalogRows().map((row) => row.path)).toEqual([
      "/mail-2",
      "/merge-2",
      "/forms-2",
    ]);
    applyDispatchCatalog({ apps, builder: false });
    expect(currentWorkspaceCatalogInput().sessionPanePaths).toEqual([]);
    expect(workspaceAppLinkEntries().some((entry) => entry.appId === "analytics")).toBe(false);
    expect(workspaceAppEntries().map((entry) => entry.appId)).toEqual(["mail", "merge"]);
  } finally {
    applyDispatchCatalog(
      DESKTOP_WORKSPACES[0]!.apps.map((app) => ({ path: app.startPath, name: app.displayName })),
    );
  }
});

it("uses the resolved app identity when installations share an override URL", () => {
  const override = "http://127.0.0.1:4173/app";
  try {
    applyDispatchCatalog([
      { path: "/mail-2", name: "Mail" },
      { path: "/calendar-2", name: "Calendar" },
    ]);
    const mail = workspaceAppEntries().find((entry) => entry.appId === "mail")!;
    const calendar = workspaceAppEntries().find((entry) => entry.appId === "calendar")!;
    setWorkspaceAppUrlOverrides(
      new Map([
        [mail.profileId, override],
        [calendar.profileId, override],
      ]),
    );
    expect(workspaceAppEntryFor(override)).toBeUndefined();
    expect(workspaceAppEntryFor(override, "calendar")?.profileId).toBe(calendar.profileId);
    expect(workspaceAppEntryFor(mail.url, "mail")?.url).toBe(override);
    expect(workspaceAppEntryFor(mail.url, "calendar")).toBeUndefined();
  } finally {
    setDesktopCatalog(null);
    setWorkspaceAppUrlOverrides(new Map());
  }
});

it("caches descriptions for the next launch but keeps them out of the server's catalog rows", () => {
  const stored = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => stored.get(key) ?? null,
    setItem: (key: string, value: string) => stored.set(key, value),
  });
  try {
    applyDispatchCatalog([{ path: "/mail-2", name: "Mail", description: "Team inbox" }]);
    expect(workspaceAppEntries()[0]?.description).toBe("Team inbox");
    expect(currentCatalogRows()).toEqual([{ path: "/mail-2", name: "Mail", icon: "mail" }]);
    const cached: unknown = JSON.parse(stored.get("agent-native:dispatch-catalog:v1")!);
    expect(parseDispatchCatalog(cached)?.apps[0]?.description).toBe("Team inbox");
  } finally {
    vi.unstubAllGlobals();
    setDesktopCatalog(null);
    setWorkspaceAppUrlOverrides(new Map());
  }
});

it("keeps catalogue order for the @ menu while pinned apps lead the main list", () => {
  setPinnedApps([]);
  const before = workspaceAppCatalogEntries().map((entry) => entry.profileId);
  const last = workspaceAppEntries().at(-1)!;
  try {
    setPinnedApps([last]);
    expect(workspaceAppEntries()[0]?.profileId).toBe(last.profileId);
    expect(workspaceAppCatalogEntries().map((entry) => entry.profileId)).toEqual(before);
  } finally {
    setPinnedApps([]);
  }
});

it("opens an app at the local address the desktop gives it, and leaves other apps alone", () => {
  const local = "http://127.0.0.1:4310/calendar-2";
  vi.stubGlobal("desktopBridge", {
    getAppUrlOverride: (app: string) => (app === "calendar" ? local : null),
  });
  try {
    applyDispatchCatalog([
      { path: "/mail-2", name: "Mail" },
      { path: "/calendar-2", name: "Calendar" },
    ]);
    const urlOf = (app: string) => workspaceAppEntries().find((entry) => entry.appId === app)?.url;
    expect(urlOf("calendar")).toBe(local);
    expect(urlOf("mail")).toBe("https://labs.agent-native.com/mail-2");
    expect(workspaceAppEntryFor(local, "calendar")?.appId).toBe("calendar");
  } finally {
    vi.unstubAllGlobals();
    setDesktopCatalog(null);
    setWorkspaceAppUrlOverrides(new Map());
  }
});
