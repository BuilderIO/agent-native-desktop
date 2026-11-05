import { afterEach, expect, it, vi } from "vite-plus/test";
import { DESKTOP_ORIGIN_ALLOWLIST, DESKTOP_WORKSPACES, resolveWorkspaceApps } from "./appProfile";

/**
 * The per-app shortcut only opens, switches or hides an app window. Whether the chat pane is open
 * beside an app is one sticky state of its own (Steve 11/4), so toggling an app off and back must
 * leave it exactly as it was. Proof launches disable the OS shortcut
 * (--agent-native-proof-no-shortcut), so this pins the guarantee the shortcut relies on.
 */
afterEach(() => {
  vi.unstubAllGlobals();
});

async function setup() {
  vi.resetModules();
  const stored = new Map<string, string>();
  vi.stubGlobal("window", {
    localStorage: {
      getItem: (key: string) => stored.get(key) ?? null,
      setItem: (key: string, value: string) => stored.set(key, value),
      removeItem: (key: string) => stored.delete(key),
    },
  });
  vi.stubGlobal("desktopBridge", undefined);
  const apps = await import("./WorkspaceApps");
  const entries = resolveWorkspaceApps(DESKTOP_WORKSPACES, DESKTOP_ORIGIN_ALLOWLIST).entries;
  return { ...apps, entries };
}

it("leaves the chat pane exactly as it was when an app is toggled off and back", async () => {
  const app = await setup();
  // chat open beside the app
  await app.openWorkspaceApp(app.entries[0]!, "panel");
  expect(app.currentWorkspaceAppMode()).toBe("panel");

  // the shortcut hides the app, then brings it back
  await app.closeWorkspaceApp();
  expect(app.currentWorkspaceAppMode()).toBe("panel");
  await app.openWorkspaceApp(app.entries[0]!);
  expect(app.currentWorkspaceAppMode()).toBe("panel");
});

it("does not open the chat when the app returns with it closed", async () => {
  const app = await setup();
  await app.openWorkspaceApp(app.entries[0]!, "fullPage");
  expect(app.currentWorkspaceAppMode()).toBe("fullPage");

  await app.closeWorkspaceApp();
  expect(app.currentWorkspaceAppMode()).toBe("fullPage");
  await app.openWorkspaceApp(app.entries[0]!);
  expect(app.currentWorkspaceAppMode()).toBe("fullPage");
});
