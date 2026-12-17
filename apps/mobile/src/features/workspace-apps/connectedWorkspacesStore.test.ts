import { LABS_ORIGIN, type ConnectedWorkspace } from "@agent-native/shell/appProfile";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

vi.mock("expo-file-system", () => ({
  File: vi.fn(),
  Paths: { document: "" },
}));

import {
  connectedWorkspacesStore,
  createConnectedWorkspacesStore,
  discoverMobileWorkspace,
  MobileWorkspaceConnectionError,
  type ConnectedWorkspacesStorage,
} from "./connectedWorkspacesStore";
import { findCatalogApp, getAllApps, getWorkspaceAppGroups, isKnownAppId } from "./mobileApps";
import {
  createOpenAppsStore,
  createPinnedAppsStore,
  type PinnedAppsStorage,
} from "./pinnedAppsStore";

function memoryWorkspaceStorage(initial: ReadonlyArray<ConnectedWorkspace> | null = null) {
  let saved: ReadonlyArray<ConnectedWorkspace> | null = initial;
  const storage: ConnectedWorkspacesStorage = {
    load: async () => saved,
    save: async (workspaces) => {
      saved = workspaces;
    },
  };
  return { storage, read: () => saved };
}

function memoryPinStorage(initial: ReadonlyArray<string> | null = null) {
  let saved: ReadonlyArray<string> | null = initial;
  const storage: PinnedAppsStorage = {
    load: async () => saved,
    save: async (ids) => {
      saved = ids;
    },
  };
  return { storage, read: () => saved };
}

const VALID_ORIGIN = "https://workspace-a.example";

function mockWorkspaceFetch(options: {
  readonly card?: unknown;
  readonly catalog?: unknown;
  readonly cardOk?: boolean;
}) {
  return vi.fn(async (url: string) => {
    if (url.endsWith("/dispatch/.well-known/agent-card.json")) {
      return {
        ok: options.cardOk ?? true,
        json: async () =>
          options.card ?? {
            name: "Dispatch",
            url: `${VALID_ORIGIN}/dispatch/_agent-native/a2a`,
            capabilities: { connect: true },
          },
      };
    }
    return {
      ok: options.catalog !== undefined,
      json: async () => options.catalog ?? null,
    };
  });
}

afterEach(() => {
  for (const ws of connectedWorkspacesStore.getConnectedWorkspaces()) {
    connectedWorkspacesStore.removeWorkspace(ws.origin);
  }
});

describe("discoverMobileWorkspace", () => {
  it("discovers an Agent-Native workspace from its A2A Agent Card", async () => {
    const workspace = await discoverMobileWorkspace("workspace-a.example/some/path", {
      existingOrigins: [],
      fetchImpl: mockWorkspaceFetch({}),
    });
    expect(workspace.origin).toBe(VALID_ORIGIN);
    expect(workspace.displayName).toBe("workspace-a.example");
    expect(workspace.apps.map((app) => app.appId)).toEqual(["dispatch"]);
  });

  it("populates workspace apps immediately when catalog probe succeeds", async () => {
    const workspace = await discoverMobileWorkspace(VALID_ORIGIN, {
      existingOrigins: [],
      fetchImpl: mockWorkspaceFetch({
        catalog: {
          apps: [
            { path: "/fleet", name: "Fleet", status: "ready" },
            { path: "/community", name: "Community", status: "ready" },
            { path: "/dispatch", name: "Dispatch", isDispatch: true },
          ],
        },
      }),
    });
    expect(workspace.apps.map((app) => app.appId)).toEqual(["fleet", "community", "dispatch"]);
  });

  it("rejects invalid URLs, built-in Labs, duplicates, and non-workspace endpoints", async () => {
    await expect(
      discoverMobileWorkspace("not a url", {
        existingOrigins: [],
        fetchImpl: mockWorkspaceFetch({}),
      }),
    ).rejects.toMatchObject({ code: "invalid-url" });

    await expect(
      discoverMobileWorkspace("https://labs.agent-native.com", {
        existingOrigins: [],
        fetchImpl: mockWorkspaceFetch({}),
      }),
    ).rejects.toMatchObject({ code: "built-in" });

    await expect(
      discoverMobileWorkspace(VALID_ORIGIN, {
        existingOrigins: [VALID_ORIGIN],
        fetchImpl: mockWorkspaceFetch({}),
      }),
    ).rejects.toMatchObject({ code: "duplicate" });

    await expect(
      discoverMobileWorkspace(VALID_ORIGIN, {
        existingOrigins: [],
        fetchImpl: mockWorkspaceFetch({
          card: {
            name: "Other",
            url: "https://other.example/dispatch/_agent-native/a2a",
            capabilities: { connect: true },
          },
        }),
      }),
    ).rejects.toBeInstanceOf(MobileWorkspaceConnectionError);
  });
});

describe("connectedWorkspacesStore + mobileApps + pinning", () => {
  it("drops Builder-only launcher apps when the Labs session is lost", () => {
    const { storage } = memoryWorkspaceStorage();
    const store = createConnectedWorkspacesStore({ storage, syncShell: false });
    const apps = [
      { path: "/merge-2", name: "Merge" },
      { path: "/brain-2", name: "Brain" },
      { path: "/social", name: "Social" },
    ];
    expect(store.applyWorkspaceCatalog(LABS_ORIGIN, { apps, builder: true })).toBe(true);
    expect(store.getLabsWorkspace()?.apps.map((app) => app.appId)).toEqual(["merge", "brain"]);
    expect(store.applyWorkspaceCatalog(LABS_ORIGIN, null)).toBe(false);
    expect(store.getLabsWorkspace()?.apps.map((app) => app.appId)).toEqual(["merge"]);
  });

  it("persists connected workspaces and updates apps when signed-in catalog arrives", async () => {
    const { storage, read } = memoryWorkspaceStorage();
    const store1 = createConnectedWorkspacesStore({ storage, syncShell: false });
    const initial = await discoverMobileWorkspace(VALID_ORIGIN, {
      existingOrigins: [],
      fetchImpl: mockWorkspaceFetch({}),
    });
    store1.connectWorkspace(initial);
    expect(store1.getConnectedWorkspaces()).toHaveLength(1);

    const updated = store1.applyWorkspaceCatalog(VALID_ORIGIN, {
      apps: [
        { path: "/fleet", name: "Fleet", status: "ready" },
        { path: "/community", name: "Community", status: "ready" },
      ],
    });
    expect(updated).toBe(true);
    expect(store1.getConnectedWorkspaces()[0]?.apps.map((app) => app.appId)).toEqual([
      "fleet",
      "community",
      "dispatch",
    ]);

    const store2 = createConnectedWorkspacesStore({ storage, syncShell: false });
    await store2.hydrate();
    expect(store2.getConnectedWorkspaces()).toEqual(read());
  });

  it("exposes Labs Chat (slack-2), Merge, and connected Fleet & Community apps for pinning and opening", async () => {
    for (const appId of ["mail", "calendar", "content", "team-chat"]) {
      expect(
        getAllApps().find((app) => app.app === appId)?.supportsDuoEdgeToEdge,
        `${appId} should support Duo edge-to-edge`,
      ).toBe(true);
    }
    expect(getAllApps().find((app) => app.app === "tasks")?.supportsDuoEdgeToEdge).toBeUndefined();

    const workspace = await discoverMobileWorkspace(VALID_ORIGIN, {
      existingOrigins: [],
      fetchImpl: mockWorkspaceFetch({
        catalog: {
          apps: [
            { path: "/fleet", name: "Fleet", status: "ready" },
            { path: "/community", name: "Community", status: "ready" },
          ],
        },
      }),
    });
    connectedWorkspacesStore.connectWorkspace(workspace);

    const groups = getWorkspaceAppGroups();
    expect(groups.map((g) => g.workspaceName)).toEqual(["Agent Native", "workspace-a.example"]);

    const fleetId = `${workspace.workspaceId}:fleet`;
    const communityId = `${workspace.workspaceId}:community`;
    expect(isKnownAppId("team-chat")).toBe(true);
    expect(isKnownAppId("merge")).toBe(true);
    expect(isKnownAppId(fleetId)).toBe(true);
    expect(isKnownAppId(communityId)).toBe(true);
    expect(findCatalogApp(`${VALID_ORIGIN}/fleet`)?.app).toBe(fleetId);
    expect(findCatalogApp(`${VALID_ORIGIN}/community`)?.app).toBe(communityId);
    expect(
      getAllApps().some(
        (app) => app.app === "team-chat" && app.name === "Agent-Native Team Chat" && app.ready,
      ),
    ).toBe(true);

    const { storage: pinStorage } = memoryPinStorage();
    const pins = createPinnedAppsStore({ storage: pinStorage });
    const opens = createOpenAppsStore();
    expect(pins.isPinned("team-chat")).toBe(true);
    pins.togglePin("merge");
    pins.togglePin(fleetId);
    pins.togglePin(communityId);
    opens.recordOpen(fleetId);
    expect(pins.isPinned("merge")).toBe(true);
    expect(pins.isPinned(fleetId)).toBe(true);
    expect(pins.isPinned(communityId)).toBe(true);
    expect(opens.getOpenIds()).toContain(fleetId);

    // Disconnecting removes the workspace's apps and pruning drops stale pins/open entries.
    connectedWorkspacesStore.removeWorkspace(VALID_ORIGIN);
    pins.pruneUnknown();
    opens.pruneUnknown();
    expect(pins.isPinned(fleetId)).toBe(false);
    expect(pins.isPinned(communityId)).toBe(false);
    expect(pins.isPinned("team-chat")).toBe(true);
    expect(pins.isPinned("merge")).toBe(true);
    expect(opens.getOpenIds()).not.toContain(fleetId);
  });
});
