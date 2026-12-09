import { expect, it, vi } from "vite-plus/test";
import { parseDispatchCatalog, setDesktopCatalog, workspaceRpcAppId } from "./appProfile";
import {
  applyDispatchCatalog,
  filterSmokeWorkspaceApps,
  filterObservedWorkspaceApps,
  currentCatalogRows,
  setShowLabsApps,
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

it("keeps the full catalog for server sync and restores Labs apps without losing URL overrides", () => {
  const rows = [
    { path: "/mail-2", name: "Mail" },
    { path: "/crm-2", name: "CRM" },
    { path: "/custom-app", name: "Custom app" },
  ];
  try {
    setShowLabsApps(false);
    applyDispatchCatalog(rows);
    const mail = workspaceAppEntries()[0]!;
    const crm = workspaceAppLinkEntries().find((entry) => entry.appId === "crm")!;
    setPinnedApps([crm]);
    setWorkspaceAppUrlOverrides(new Map([[mail.profileId, "http://127.0.0.1:4173/mail"]]));
    expect(workspaceAppEntryFor(mail.url)?.url).toBe("http://127.0.0.1:4173/mail");
    expect(workspaceAppEntryFor("http://127.0.0.1:4173/mail")?.profileId).toBe(mail.profileId);
    for (const enabled of [false, true, false, true]) {
      setShowLabsApps(enabled);
      expect(workspaceAppEntries().map((entry) => entry.appId)).toEqual(
        enabled ? ["crm", "mail", "custom-app", "dispatch"] : ["mail"],
      );
      expect(workspaceAppEntryFor(mail.url)?.url).toBe("http://127.0.0.1:4173/mail");
      expect(workspaceAppEntryFor(crm.url)?.profileId).toBe(crm.profileId);
      expect(currentCatalogRows().map((row) => row.path)).toEqual(rows.map((row) => row.path));
    }
  } finally {
    setPinnedApps([]);
    setDesktopCatalog(null);
    setWorkspaceAppUrlOverrides(new Map());
    setShowLabsApps(false);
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
    setShowLabsApps(false);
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
