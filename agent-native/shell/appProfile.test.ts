import {
  appOriginForProfile,
  appNavigationAllowed,
  appSessionProfileId,
  parseDispatchCatalog,
  withDispatchPane,
  desktopWorkspaces,
  setDesktopCatalog,
  normalizeWorkspaceOrigin,
  connectedWorkspaceId,
  parseWorkspaceDispatchCatalog,
  setConnectedDesktopWorkspaces,
  parseAppUrlOverrides,
  isPreviewWorkspaceApp,
  LABS_WORKSPACE_ID,
} from "./appProfile";
import { describe, expect, it } from "vite-plus/test";

import {
  DESKTOP_WORKSPACES,
  DESKTOP_ORIGIN_ALLOWLIST,
  CRM_BETA_ORIGIN,
  LOOPBACK_FIXTURE_ORIGIN,
  PROOF_ORIGIN_ALLOWLIST,
  SYNTHETIC_WORKSPACES,
  checkAppOrigin,
  encodeAppProfileId,
  resolveAppEntry,
  resolveAppPath,
  resolveAppUrl,
  resolveWorkspaceApps,
  shellAppKey,
  toPreviewOpenFields,
  type AppDescriptor,
  type WorkspaceDescriptor,
} from "./appProfile";

const loopbackApp: AppDescriptor = {
  appId: "crm",
  displayName: "CRM",
  origin: LOOPBACK_FIXTURE_ORIGIN,
  startPath: "/apps/crm",
  capabilities: ["preview"],
  source: "loopback-fixture",
};

const betaApp: AppDescriptor = {
  ...loopbackApp,
  displayName: "CRM (beta)",
  origin: CRM_BETA_ORIGIN,
  source: "crm-beta",
};

const workspace = (
  workspaceId: string,
  apps: ReadonlyArray<AppDescriptor>,
): WorkspaceDescriptor => ({
  workspaceId,
  displayName: workspaceId,
  apps,
});

describe("encodeAppProfileId", () => {
  it("is stable for the same workspace and app", () => {
    expect(encodeAppProfileId("workspace-default", "crm")).toBe(
      encodeAppProfileId("workspace-default", "crm"),
    );
  });

  it("never collides across workspaces that share an app id", () => {
    expect(encodeAppProfileId("workspace-default", "crm")).not.toBe(
      encodeAppProfileId("workspace-beta", "crm"),
    );
  });

  it("never collides across apps within one workspace", () => {
    expect(encodeAppProfileId("workspace-default", "crm")).not.toBe(
      encodeAppProfileId("workspace-default", "tasks"),
    );
  });

  it("uses an unambiguous bounded encoding for the longest accepted ids", () => {
    const id = encodeAppProfileId("w".repeat(20), "a".repeat(20));
    expect(id.length).toBeLessThanOrEqual(64);
    expect(id).toBe("anapp-20-wwwwwwwwwwwwwwwwwwww-20-aaaaaaaaaaaaaaaaaaaa");
  });

  it("rejects empty, unsafe, or oversized identity segments", () => {
    expect(() => encodeAppProfileId("", "crm")).toThrow();
    expect(() => encodeAppProfileId("workspace", "cr/m")).toThrow();
    expect(() => encodeAppProfileId("w".repeat(21), "crm")).toThrow();
  });

  it("separates ids whose unframed concatenation would match", () => {
    expect(encodeAppProfileId("ab", "c")).not.toBe(encodeAppProfileId("a", "bc"));
  });
});

describe("checkAppOrigin", () => {
  it("accepts the exact loopback fixture origin", () => {
    expect(checkAppOrigin(LOOPBACK_FIXTURE_ORIGIN, PROOF_ORIGIN_ALLOWLIST)).toEqual({
      ok: true,
      origin: LOOPBACK_FIXTURE_ORIGIN,
    });
  });

  it("accepts the explicit CRM beta origin", () => {
    expect(checkAppOrigin(CRM_BETA_ORIGIN, PROOF_ORIGIN_ALLOWLIST).ok).toBe(true);
  });

  it("rejects an origin that is not on the allowlist", () => {
    expect(checkAppOrigin("https://evil.example", PROOF_ORIGIN_ALLOWLIST)).toEqual({
      ok: false,
      reason: "origin-not-allowed",
    });
  });

  it("rejects near-miss loopback origins instead of fuzzy matching", () => {
    for (const near of [
      "http://localhost:4173",
      "https://127.0.0.1:4173",
      "http://127.0.0.1:4174",
      "http://127.0.0.1:4173/extra",
    ]) {
      expect(checkAppOrigin(near, PROOF_ORIGIN_ALLOWLIST).ok).toBe(false);
    }
  });

  it("rejects credentials in the origin", () => {
    expect(checkAppOrigin("http://user:pass@127.0.0.1:4173", PROOF_ORIGIN_ALLOWLIST)).toEqual({
      ok: false,
      reason: "credentials-in-origin",
    });
  });

  it("rejects non-web protocols even if listed", () => {
    expect(checkAppOrigin("file:///tmp", { origins: ["file:///tmp"] })).toEqual({
      ok: false,
      reason: "malformed-origin",
    });
  });
});

describe("resolveAppPath", () => {
  it("keeps a plain same-origin path", () => {
    expect(resolveAppPath("/apps/crm")).toBe("/apps/crm");
  });

  it.each([
    ["absolute url", "https://evil.example/x"],
    ["protocol relative", "//evil.example/x"],
    ["traversal", "/apps/../../etc/passwd"],
    ["backslash", "/apps\\crm"],
    ["missing leading slash", "apps/crm"],
    ["raw whitespace", "/apps/cr m"],
    ["control character", "/apps/cr\u0000m"],
    ["encoded traversal", "/apps/%2e%2e/etc"],
    ["query", "/apps/crm?redirect=https://evil.example"],
    ["fragment", "/apps/crm#section"],
  ])("rejects %s", (_label, path) => {
    expect(resolveAppPath(path)).toBeNull();
  });
});

describe("resolveAppUrl", () => {
  it("resolves an allowlisted app to a credential-free same-origin url", () => {
    expect(resolveAppUrl(loopbackApp, PROOF_ORIGIN_ALLOWLIST)).toBe(
      "http://127.0.0.1:4173/apps/crm",
    );
  });

  it("returns null when the origin is not allowlisted", () => {
    expect(
      resolveAppUrl({ ...loopbackApp, origin: "https://evil.example" }, PROOF_ORIGIN_ALLOWLIST),
    ).toBeNull();
  });

  it("returns null when the start path is unsafe", () => {
    expect(
      resolveAppUrl({ ...loopbackApp, startPath: "//evil.example" }, PROOF_ORIGIN_ALLOWLIST),
    ).toBeNull();
  });
});

describe("resolveAppEntry", () => {
  it("keeps both same-app-id CRM entries as distinct profiles", () => {
    const loopback = resolveAppEntry(
      workspace("workspace-default", [loopbackApp]),
      loopbackApp,
      PROOF_ORIGIN_ALLOWLIST,
    );
    const beta = resolveAppEntry(
      workspace("workspace-beta", [betaApp]),
      betaApp,
      PROOF_ORIGIN_ALLOWLIST,
    );
    expect(loopback.ok).toBe(true);
    expect(beta.ok).toBe(true);
    if (!loopback.ok || !beta.ok) return;
    expect(loopback.entry.appId).toBe("crm");
    expect(beta.entry.appId).toBe("crm");
    expect(loopback.entry.profileId).not.toBe(beta.entry.profileId);
    expect(loopback.entry.url).not.toBe(beta.entry.url);
  });

  it("labels exactly one CRM entry as the beta entry", () => {
    const { entries } = resolveWorkspaceApps(SYNTHETIC_WORKSPACES, PROOF_ORIGIN_ALLOWLIST);
    const crmEntries = entries.filter((entry) => entry.appId === "crm");
    expect(crmEntries).toHaveLength(3);
    expect(crmEntries.filter((entry) => entry.source === "crm-beta")).toHaveLength(1);
    expect(crmEntries.filter((entry) => entry.source === "loopback-fixture")).toHaveLength(2);
    expect(new Set(crmEntries.map((entry) => entry.profileId)).size).toBe(3);
  });

  it("reports the reason instead of silently dropping a rejected descriptor", () => {
    const { entries, rejected } = resolveWorkspaceApps(
      [workspace("workspace-default", [{ ...loopbackApp, origin: "https://evil.example" }])],
      PROOF_ORIGIN_ALLOWLIST,
    );
    expect(entries).toHaveLength(0);
    expect(rejected).toEqual([
      { workspaceId: "workspace-default", appId: "crm", reason: "origin-not-allowed" },
    ]);
  });
});

describe("shellAppKey", () => {
  it("keys on workspace and app, never display name", () => {
    expect(shellAppKey({ workspaceId: "a", appId: "crm" })).not.toBe(
      shellAppKey({ workspaceId: "b", appId: "crm" }),
    );
  });
});

describe("toPreviewOpenFields", () => {
  it("emits only the existing PreviewOpenInput fields Root forwards", () => {
    const resolved = resolveAppEntry(
      workspace("workspace-default", [loopbackApp]),
      loopbackApp,
      PROOF_ORIGIN_ALLOWLIST,
    );
    expect(resolved.ok).toBe(true);
    if (!resolved.ok) return;
    const threadId = "thread-1" as Parameters<typeof toPreviewOpenFields>[1];
    expect(toPreviewOpenFields(resolved.entry, threadId)).toEqual({
      threadId,
      url: "http://127.0.0.1:4173/apps/crm",
      profileId: resolved.entry.profileId,
    });
  });
});

describe("app navigation boundary", () => {
  it("rejects unknown profiles and cross-origin redirects even to another allowed app", () => {
    const fixtureOrigin = appOriginForProfile(encodeAppProfileId("default", "crm"));
    expect(appNavigationAllowed("http://127.0.0.1:4173/apps/crm", fixtureOrigin)).toBe(true);
    expect(appNavigationAllowed("https://beta-crm-2.netlify.app/", fixtureOrigin)).toBe(false);
    expect(appNavigationAllowed("https://example.com", fixtureOrigin)).toBe(false);
    expect(appNavigationAllowed("http://user:pass@127.0.0.1:4173/", fixtureOrigin)).toBe(false);
    expect(appNavigationAllowed("file:///tmp/private", fixtureOrigin)).toBe(false);
    expect(() => appOriginForProfile("anapp-unknown")).toThrow("Unknown proof app profile");
  });
});

it("uses the registered remote beta host and rejects the legacy deployment alias", () => {
  const remote = resolveWorkspaceApps(SYNTHETIC_WORKSPACES, PROOF_ORIGIN_ALLOWLIST).entries.filter(
    (entry) => entry.source === "crm-beta",
  );
  expect(remote).toHaveLength(1);
  expect(appOriginForProfile(remote[0]!.profileId)).toBe(CRM_BETA_ORIGIN);
  expect(new URL(remote.at(0)?.url ?? "").origin).toBe("https://beta.crm-2.agent-native.com");
  expect(appNavigationAllowed("https://beta-crm-2.netlify.app/", CRM_BETA_ORIGIN)).toBe(false);
});

it("maps the fallback apps onto the shared Labs origin with stable app identities", () => {
  const { entries, rejected } = resolveWorkspaceApps(DESKTOP_WORKSPACES, DESKTOP_ORIGIN_ALLOWLIST);
  expect(rejected).toEqual([]);
  expect(entries.map((entry) => new URL(entry.url).pathname)).toEqual([
    "/mail-2",
    "/calendar-2",
    "/content-2",
    "/tasks-2",
    "/slack-2",
    "/crm-2",
    "/analytics-2",
    "/meeting-notes-2",
    "/voice-2",
    "/clips",
    "/decks-2",
    "/design",
    "/social",
    "/brain-2",
    "/automations-2",
    "/gtm-2",
    "/forms-2",
    "/product-analytics-2",
    "/scheduling-2",
  ]);
  for (const entry of entries) {
    expect(new URL(entry.url).origin).toBe("https://labs.agent-native.com");
    expect(appOriginForProfile(entry.profileId)).toBe("https://labs.agent-native.com");
  }
  expect(new Set(entries.map((entry) => entry.profileId)).size).toBe(19);
  expect(entries[4]).toMatchObject({
    workspaceId: "beta",
    appId: "team-chat",
    displayName: "Team Chat",
    catalogId: "slack-2",
    icon: "hash",
    profileId: "anapp-4-beta-9-team-chat",
    url: "https://labs.agent-native.com/slack-2",
  });
  expect(entries[9]?.url).toBe("https://labs.agent-native.com/clips");
  expect(entries[10]).toMatchObject({
    workspaceId: "beta",
    appId: "slides",
    catalogId: "decks-2",
    profileId: "anapp-4-beta-6-slides",
    url: "https://labs.agent-native.com/decks-2",
  });
  expect(entries[11]).toMatchObject({ appId: "design", catalogId: "design", icon: "palette" });
  expect(checkAppOrigin("https://beta.slides.agent-native.com", DESKTOP_ORIGIN_ALLOWLIST).ok).toBe(
    false,
  );
  expect(
    checkAppOrigin("https://labs.agent-native.com.evil.test", DESKTOP_ORIGIN_ALLOWLIST).ok,
  ).toBe(false);
  expect(checkAppOrigin("https://beta.mail-2.agent-native.com", DESKTOP_ORIGIN_ALLOWLIST).ok).toBe(
    false,
  );
  expect(checkAppOrigin("https://beta.clips.agent-native.com", DESKTOP_ORIGIN_ALLOWLIST).ok).toBe(
    false,
  );
});

describe("Dispatch catalog", () => {
  const launch = ["mail-2", "calendar-2", "content-2", "slack-2"];
  const previews = ["clips", "design", "analytics-2", "tasks-2", "crm-2", "forms-2", "custom-app"];

  it.each([false, true])("filters non-launch apps with showLabsApps=%s", (enabled) => {
    const ids = [...launch, ...previews];
    const rows = ids.map((id) => ({ path: `/${id}`, name: id }));
    expect(parseDispatchCatalog(rows, enabled)?.apps.map((app) => app.catalogId)).toEqual(
      enabled ? ids : launch,
    );
    setDesktopCatalog(parseDispatchCatalog(rows, true));
    try {
      expect(desktopWorkspaces(enabled)[0]?.apps.map((app) => app.catalogId)).toEqual(
        enabled ? ids : launch,
      );
      expect(desktopWorkspaces(!enabled)[0]?.apps.map((app) => app.catalogId)).toEqual(
        !enabled ? ids : launch,
      );
    } finally {
      setDesktopCatalog(null);
    }
  });

  it("hides Labs apps by default in live catalogs and the offline fallback", () => {
    expect(parseDispatchCatalog(previews.map((id) => ({ path: `/${id}` })))?.apps).toEqual([]);
    expect(
      desktopWorkspaces()[0]
        ?.apps.map((app) => app.catalogId)
        .sort(),
    ).toEqual([...launch].sort());
  });

  // Trimmed from a live `list-workspace-apps` answer for the QA workspace.
  const dispatch = [
    { id: "dispatch", name: "Dispatch", path: "/dispatch", isDispatch: true, status: "ready" },
    { id: "mail-2", name: "Mail", path: "/mail-2", status: "ready", url: "https://evil.example/x" },
    { id: "decks-2", name: "Decks", path: "/decks-2", status: "ready" },
    { id: "crm-2", icon: "users", name: "CRM", path: "/crm-2", status: "ready" },
    { id: "forms-2", icon: "forms", name: "Forms", path: "/forms-2", status: "ready" },
    { id: "social", name: "Social", path: "/social", status: "ready" },
    { id: "gtm-2", name: "GTM", path: "/gtm-2", status: "pending" },
    { id: "old-2", name: "Old", path: "/old-2", status: "ready", archived: true },
    { id: "bad", name: "Bad", path: "/../escape", status: "ready" },
  ];

  it("lists Dispatch's ready apps on the Labs origin, keeping known app ids", () => {
    const workspace = parseDispatchCatalog(dispatch, true);
    const { entries, rejected } = resolveWorkspaceApps([workspace!], DESKTOP_ORIGIN_ALLOWLIST);
    expect(rejected).toEqual([]);
    expect(
      entries.map(({ appId, catalogId, displayName, icon, url }) => ({
        appId,
        catalogId,
        displayName,
        icon,
        url,
      })),
    ).toEqual([
      {
        appId: "mail",
        catalogId: "mail-2",
        displayName: "Mail",
        icon: "mail",
        url: "https://labs.agent-native.com/mail-2",
      },
      {
        appId: "slides",
        catalogId: "decks-2",
        displayName: "Decks",
        icon: "presentation",
        url: "https://labs.agent-native.com/decks-2",
      },
      {
        appId: "crm",
        catalogId: "crm-2",
        displayName: "CRM",
        icon: "users",
        url: "https://labs.agent-native.com/crm-2",
      },
      {
        appId: "forms",
        catalogId: "forms-2",
        displayName: "Forms",
        icon: "forms",
        url: "https://labs.agent-native.com/forms-2",
      },
      {
        appId: "social",
        catalogId: "social",
        displayName: "Social",
        icon: "share",
        url: "https://labs.agent-native.com/social",
      },
    ]);
    // An app Dispatch adds later still gets a Labs session and origin from its profile alone.
    const forms = entries.find((entry) => entry.appId === "forms")!;
    expect(appOriginForProfile(forms.profileId)).toBe("https://labs.agent-native.com");
    expect(appSessionProfileId(forms.profileId)).toBe(appSessionProfileId(entries[0]!.profileId));
  });

  it("rejects answers that are not a usable list, so the last good list stays", () => {
    for (const value of [null, "x", {}, { error: "Unauthenticated" }, [], [dispatch[0]]])
      expect(parseDispatchCatalog(value)).toBeNull();
    expect(parseDispatchCatalog({ apps: [dispatch[1]] })?.apps).toHaveLength(1);
  });

  it("carries Dispatch's app descriptions, falling back to the built-in Labs line", () => {
    const workspace = parseDispatchCatalog(
      [
        { name: "Mail", path: "/mail-2", description: "  Your team's inbox  " },
        { name: "Decks", path: "/decks-2", description: null },
        { name: "Custom", path: "/custom-app", description: "" },
        { name: "Other", path: "/other-app", description: 42 },
      ],
      true,
    )!;
    const { entries } = resolveWorkspaceApps([workspace], DESKTOP_ORIGIN_ALLOWLIST);
    expect(entries.map(({ appId, description }) => ({ appId, description }))).toEqual([
      { appId: "mail", description: "Your team's inbox" },
      { appId: "slides", description: "Decks and presentations" },
      { appId: "custom-app", description: undefined },
      { appId: "other-app", description: undefined },
    ]);
    expect(entries.filter((entry) => "description" in entry)).toHaveLength(2);
    expect(DESKTOP_WORKSPACES[0]!.apps.find((app) => app.catalogId === "design")?.description).toBe(
      "Screens and prototypes",
    );
  });

  it("never gives two apps the same id", () => {
    const workspace = parseDispatchCatalog(
      [
        { name: "Mail", path: "/mail-2" },
        { name: "Mail classic", path: "/mail" },
        { name: "Forms", path: "/forms-2" },
        { name: "Forms classic", path: "/forms" },
      ],
      true,
    );
    expect(workspace?.apps.map((app) => [app.appId, app.catalogId])).toEqual([
      ["mail", "mail-2"],
      ["forms", "forms-2"],
    ]);
  });
});

it("adds the Dispatch pane to the shell without changing the catalog", () => {
  const withPane = withDispatchPane(DESKTOP_WORKSPACES);
  expect(withPane[0]?.apps.at(-1)).toMatchObject({
    appId: "dispatch",
    catalogId: "dispatch",
    startPath: "/dispatch",
  });
  expect(DESKTOP_WORKSPACES[0]?.apps.some((app) => app.catalogId === "dispatch")).toBe(false);
  expect(withDispatchPane(withPane)[0]?.apps).toHaveLength(withPane[0]!.apps.length);
});

describe("connected workspace apps", () => {
  it("ships only Labs and keeps the undeployed Labs Fleet copy excluded", () => {
    expect(desktopWorkspaces().map((workspace) => workspace.workspaceId)).toEqual(["beta"]);
    expect(DESKTOP_ORIGIN_ALLOWLIST.origins).not.toContain("https://agent-workspace.builder.io");
    expect(parseDispatchCatalog([{ path: "/fleet-2", name: "Fleet" }], true)).toBeNull();
  });

  it("normalizes workspace URLs and refuses credentials and non-web schemes", () => {
    expect(normalizeWorkspaceOrigin(" example.com/apps?q=1#top ")).toBe("https://example.com");
    expect(normalizeWorkspaceOrigin("https://EXAMPLE.com:443/deep/path")).toBe(
      "https://example.com",
    );
    expect(normalizeWorkspaceOrigin("http://localhost:4444/app")).toBe("http://localhost:4444");
    for (const input of [
      "",
      "not a url",
      "https://",
      "https://user:pass@example.com",
      "javascript:alert(1)",
      "file:///tmp/app",
      "//example.com",
    ])
      expect(() => normalizeWorkspaceOrigin(input)).toThrow();
  });

  it("keeps a connected catalog on its origin and revokes it when removed", () => {
    const origin = "https://workspace.example";
    const descriptor = { origin, workspaceId: connectedWorkspaceId(origin), displayName: "Team" };
    const workspace = parseWorkspaceDispatchCatalog(
      [
        { path: "/mail-2", name: "Team mail", url: "https://evil.example/mail" },
        { path: "/fleet-2", name: "Fleet" },
        { path: "/../bad", name: "Bad" },
        { path: "/archived", archived: true },
      ],
      descriptor,
    )!;
    expect(workspace.apps.map((app) => app.appId)).toEqual(["mail-2", "fleet-2"]);
    expect(workspace.apps.map((app) => app.origin)).toEqual([origin, origin]);
    // Built-in Labs descriptions never leak onto another workspace's app of the same path.
    expect(workspace.apps.map((app) => app.description)).toEqual([undefined, undefined]);
    expect(connectedWorkspaceId(origin)).not.toBe(connectedWorkspaceId("https://other.example"));
    setConnectedDesktopWorkspaces([{ ...workspace, origin }]);
    try {
      const { entries, rejected } = resolveWorkspaceApps([workspace], DESKTOP_ORIGIN_ALLOWLIST);
      expect(rejected).toEqual([]);
      expect(entries[0]?.url).toBe(`${origin}/mail-2`);
      expect(appOriginForProfile(entries[0]!.profileId)).toBe(origin);
      expect(() =>
        setConnectedDesktopWorkspaces([
          { ...workspace, origin, apps: [{ ...workspace.apps[0]!, startPath: "//evil.example" }] },
        ]),
      ).toThrow();
      expect(() =>
        setConnectedDesktopWorkspaces([
          {
            ...workspace,
            origin,
            apps: [{ ...workspace.apps[0]!, description: 42 as unknown as string }],
          },
        ]),
      ).toThrow();
      expect(appOriginForProfile(entries[0]!.profileId)).toBe(origin);
      expect(appSessionProfileId(entries[0]!.profileId)).toBe(
        encodeAppProfileId(workspace.workspaceId, "workspace-session"),
      );
      const laterProfile = encodeAppProfileId(workspace.workspaceId, "later-app");
      expect(appOriginForProfile(laterProfile)).toBe(origin);
      expect(appSessionProfileId(laterProfile)).toBe(
        encodeAppProfileId(workspace.workspaceId, "workspace-session"),
      );
      setConnectedDesktopWorkspaces([]);
      expect(checkAppOrigin(origin, DESKTOP_ORIGIN_ALLOWLIST).ok).toBe(false);
      expect(() => appOriginForProfile(entries[0]!.profileId)).toThrow();
    } finally {
      setConnectedDesktopWorkspaces([]);
    }
  });
});

it("gives catalog apps without an icon a deterministic fallback glyph", () => {
  const rows = [
    { id: "fleet", name: "Fleet", path: "/fleet", status: "ready" },
    { id: "community", name: "Community", path: "/community", status: "ready" },
  ];
  const read = () => parseDispatchCatalog(rows, true)?.apps ?? [];
  const first = read();
  expect(first).toHaveLength(2);
  expect(first.every((app) => typeof app.icon === "string" && app.icon.length > 0)).toBe(true);
  expect(read()).toEqual(first);
});

describe("isPreviewWorkspaceApp", () => {
  it("marks only non-launch Labs apps as Preview", () => {
    expect(isPreviewWorkspaceApp({ workspaceId: LABS_WORKSPACE_ID, catalogId: "mail-2" })).toBe(
      false,
    );
    expect(isPreviewWorkspaceApp({ workspaceId: LABS_WORKSPACE_ID, catalogId: "crm-2" })).toBe(
      true,
    );
    expect(isPreviewWorkspaceApp({ workspaceId: "acme", catalogId: "crm" })).toBe(false);
  });
});

describe("parseAppUrlOverrides", () => {
  it("accepts credential-free loopback http(s) overrides and ignores non-loopback, credentialed, and non-http schemes", () => {
    const parsed = parseAppUrlOverrides(
      [
        "mail=http://127.0.0.1:4885/mail-2",
        "calendar=http://localhost:4886",
        "tasks=http://[::1]:4887",
        "crm=https://evil.example.com",
        "slides=http://192.168.1.5:3000",
        "design=http://127.0.0.1.evil.com",
        "analytics=http://user:pass@127.0.0.1:3000",
        "forms=file:///etc/passwd",
        "clips=javascript:alert(1)",
      ].join(","),
    );
    expect([...parsed.entries()]).toEqual([
      ["mail", "http://127.0.0.1:4885/mail-2"],
      ["calendar", "http://localhost:4886/"],
      ["tasks", "http://[::1]:4887/"],
    ]);
  });
});
