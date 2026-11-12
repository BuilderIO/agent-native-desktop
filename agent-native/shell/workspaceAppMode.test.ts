import { afterEach, describe, expect, it, vi } from "vite-plus/test";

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
  // The boot work is queued as a microtask, so one microtask tick is the milestone; no real-clock wait.
  const settle = async () => {
    await Promise.resolve();
    await Promise.resolve();
  };
  return {
    ...apps,
    stored,
    settle,
    mode: () => apps.currentWorkspaceAppMode(),
    rendered: () => apps.effectiveWorkspaceAppMode(),
  };
}

describe("workspace chat column layout state", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.doUnmock("./useWorkspaceAppEntries");
  });

  it("opens the column on a first launch and records that choice", async () => {
    const app = await boot();
    expect(app.rendered()).toBe("panel");
    await app.settle();
    expect(app.stored.get(MODE_KEY)).toBe("panel");
  });

  it("keeps the saved choice when a launch path reveals the column", async () => {
    const app = await boot("fullPage");
    expect(app.rendered()).toBe("fullPage");
    app.applyWorkspaceAppMode("panel");
    await app.settle();
    // The reveal may show the column for this launch, but the saved choice is what the next launch restores.
    expect(app.stored.get(MODE_KEY)).toBe("fullPage");
  });

  it("never leaves the column open after a launch that was saved closed", async () => {
    const app = await boot("fullPage");
    // A launch path reveals the column during the launch window.
    app.applyWorkspaceAppMode("panel");
    expect(app.rendered()).toBe("fullPage");
    await app.settle();
    expect(app.stored.get(MODE_KEY)).toBe("fullPage");
  });

  it("remembers a choice made with the pane control", async () => {
    const app = await boot("fullPage");
    app.setWorkspaceAppMode("panel");
    await app.settle();
    expect(app.rendered()).toBe("panel");
    expect(app.stored.get(MODE_KEY)).toBe("panel");
  });

  it("follows the person during the launch window instead of the saved layout", async () => {
    const app = await boot("fullPage");
    app.setWorkspaceAppMode("panel");
    expect(app.rendered()).toBe("panel");
    await app.settle();
    expect(app.rendered()).toBe("panel");
    expect(app.stored.get(MODE_KEY)).toBe("panel");
  });

  it("restores an open column saved by the person", async () => {
    const app = await boot("panel");
    expect(app.rendered()).toBe("panel");
    await app.settle();
    expect(app.stored.get(MODE_KEY)).toBe("panel");
  });
});
