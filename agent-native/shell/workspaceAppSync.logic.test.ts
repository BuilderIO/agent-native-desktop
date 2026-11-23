import type { AppConnectResult } from "@t3tools/contracts";
import { describe, expect, it, vi } from "vite-plus/test";

import {
  connectedWorkspaceId,
  setConnectedDesktopWorkspaces,
  DESKTOP_ORIGIN_ALLOWLIST,
  DESKTOP_WORKSPACES,
  resolveWorkspaceApps,
} from "./appProfile";
import { CATALOG_REFRESH_MS, createWorkspaceAppSync } from "./workspaceAppSync.logic";

const [mail, calendar] = resolveWorkspaceApps(DESKTOP_WORKSPACES, DESKTOP_ORIGIN_ALLOWLIST).entries;

function setup(connectResults: AppConnectResult[], approved = true) {
  let now = 0;
  const deps = {
    readCatalog: vi.fn(async () => [{ path: "/forms-2", name: "Forms" }] as unknown),
    applyCatalog: vi.fn((value: unknown) => (Array.isArray(value) ? value : null)),
    pushCatalog: vi.fn(async () => {}),
    connect: vi.fn(
      async (_app: string) => connectResults.shift() ?? { status: "connected" as const },
    ),
    approve: vi.fn(async () => approved),
    now: () => now,
  };
  return { deps, sync: createWorkspaceAppSync(deps), advance: (ms: number) => (now += ms) };
}

const pending = {
  status: "needs_approval",
  approvalUrl: "https://labs.agent-native.com/mail-2/_agent-native/mcp/connect?user_code=ABCD-1234",
} as const;

describe("workspace app sync", () => {
  it("approves the app's device page with the signed-in pane, then connects", async () => {
    const { deps, sync } = setup([pending, { status: "connected" }]);
    await sync(mail!);
    expect(deps.approve).toHaveBeenCalledWith(mail, pending.approvalUrl);
    expect(deps.connect).toHaveBeenCalledTimes(2);
    // Connected apps are not asked again on later loads.
    await sync(mail!);
    expect(deps.connect).toHaveBeenCalledTimes(2);
  });

  it("does not ask again when the pane could not approve, until the retry window passes", async () => {
    const { deps, sync, advance } = setup([pending, pending], false);
    await sync(mail!);
    expect(deps.connect).toHaveBeenCalledTimes(1);
    await sync(mail!);
    expect(deps.connect).toHaveBeenCalledTimes(1);
    advance(30_000);
    await sync(mail!);
    expect(deps.connect).toHaveBeenCalledTimes(2);
  });

  it("refreshes the catalog from Dispatch at most once per window and sends it to the server", async () => {
    const { deps, sync, advance } = setup([]);
    await sync(mail!);
    await sync(calendar!);
    expect(deps.readCatalog).toHaveBeenCalledTimes(1);
    expect(deps.pushCatalog).toHaveBeenCalledWith([{ path: "/forms-2", name: "Forms" }], mail);
    advance(CATALOG_REFRESH_MS);
    await sync(mail!);
    expect(deps.readCatalog).toHaveBeenCalledTimes(2);
  });

  it("keeps the last list and retries on the next load when Dispatch gives no usable answer", async () => {
    const { deps, sync } = setup([]);
    deps.readCatalog.mockResolvedValueOnce({ error: "Unauthenticated" });
    await sync(mail!);
    expect(deps.pushCatalog).not.toHaveBeenCalled();
    await sync(mail!);
    expect(deps.pushCatalog).toHaveBeenCalledTimes(1);
  });

  it("leaves apps on other origins alone", async () => {
    const { deps, sync } = setup([]);
    await sync({ ...mail!, url: "http://127.0.0.1:4173/apps/crm" });
    expect(deps.connect).not.toHaveBeenCalled();
    expect(deps.readCatalog).not.toHaveBeenCalled();
    const origin = "https://workspace.example";
    const workspaceId = connectedWorkspaceId(origin);
    setConnectedDesktopWorkspaces([
      {
        origin,
        workspaceId,
        displayName: "Example",
        apps: [
          {
            appId: "mail",
            displayName: "Mail",
            origin,
            startPath: "/mail",
            capabilities: ["preview"],
            source: "workspace-app",
          },
        ],
      },
    ]);
    try {
      const entry = { ...mail!, workspaceId, url: `${origin}/mail` };
      const catalog = [{ path: "/mail", name: "Mail" }];
      const connected = setup([{ status: "connected", catalog }, { status: "connected" }]);
      await connected.sync(entry);
      expect(connected.deps.readCatalog).not.toHaveBeenCalled();
      expect(connected.deps.connect.mock.calls.map(([app]) => app)).toEqual([
        `${workspaceId}:dispatch`,
        `${workspaceId}:mail`,
      ]);
      expect(connected.deps.applyCatalog).toHaveBeenCalledWith(catalog, entry);
      await connected.sync(mail!);
      expect(connected.deps.readCatalog).toHaveBeenCalledTimes(1);
      // Falls back to the signed-in pane catalog read when Dispatch MCP yields no catalog.
      const fallback = setup([{ status: "connected" }, { status: "connected" }]);
      await fallback.sync(entry);
      expect(fallback.deps.readCatalog).toHaveBeenCalledWith(entry);
      expect(fallback.deps.pushCatalog).toHaveBeenCalledTimes(1);
      // Disconnecting and reconnecting a workspace clears its refresh window so the catalog syncs again.
      expect(connected.deps.pushCatalog).toHaveBeenCalledTimes(2);
      connected.sync.forgetWorkspace(origin, workspaceId);
      await connected.sync(entry);
      expect(connected.deps.pushCatalog).toHaveBeenCalledTimes(3);
    } finally {
      setConnectedDesktopWorkspaces([]);
    }
  });
});
