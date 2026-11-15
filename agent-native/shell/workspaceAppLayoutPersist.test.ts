import { afterEach, describe, expect, it, vi } from "vite-plus/test";

// A click in the sidebar's app list opens the app full width (PR #366) but must not rewrite the layout the person saved:
// Steve 11/4 12:29 asked that the chat state survive switching apps, and persisting the full-width transition leaked into
// the rail and the app shortcuts (measured on 0.2.462 in t3-tracks/shell-ux/chat-col-probe-0.2.462.json). This pins both
// sides of that seam: a session-only layout changes what renders, and a persisted one also writes the key.
const MODE_KEY = "agent-native:workspace-app-mode";

async function boot(seed?: string) {
  vi.resetModules();
  const stored = new Map<string, string>();
  if (seed !== undefined) stored.set(MODE_KEY, seed);
  vi.stubGlobal("window", {
    localStorage: {
      getItem: (key: string) => stored.get(key) ?? null,
      setItem: (key: string, value: string) => stored.set(key, value),
      removeItem: (key: string) => stored.delete(key),
    },
  });
  const apps = await import("./WorkspaceApps");
  const settle = async () => {
    await Promise.resolve();
    await Promise.resolve();
  };
  return { ...apps, stored, settle };
}

describe("a layout an open applies for this session only", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.doUnmock("./useWorkspaceAppEntries");
  });

  it("renders full width without rewriting the saved choice", async () => {
    const app = await boot("panel");
    await app.settle();
    expect(app.currentWorkspaceAppMode()).toBe("panel");
    app.applyWorkspaceAppLayout("fullPage", { persist: false });
    expect(app.currentWorkspaceAppMode()).toBe("fullPage");
    // The person's saved choice is untouched, so the next launch opens the way they left it.
    expect(app.stored.get(MODE_KEY)).toBe("panel");
  });

  it("leaves a first run with no saved key at all", async () => {
    const app = await boot();
    await app.settle();
    expect(app.stored.get(MODE_KEY)).toBe("panel"); // first run records the opening layout once
    app.applyWorkspaceAppLayout("fullPage", { persist: false });
    expect(app.stored.get(MODE_KEY)).toBe("panel");
    expect(app.currentWorkspaceAppMode()).toBe("fullPage");
  });

  it("still persists when the caller does not ask for a session-only change", async () => {
    const app = await boot("panel");
    await app.settle();
    app.applyWorkspaceAppLayout("fullPage");
    expect(app.currentWorkspaceAppMode()).toBe("fullPage");
    expect(app.stored.get(MODE_KEY)).toBe("fullPage");
  });

  it("persists nothing when the mode is already the saved one", async () => {
    const app = await boot("fullPage");
    await app.settle();
    app.applyWorkspaceAppLayout("fullPage", { persist: false });
    expect(app.stored.get(MODE_KEY)).toBe("fullPage");
    expect(app.currentWorkspaceAppMode()).toBe("fullPage");
  });
});
