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
  const { layoutStorage } = await import("./layoutPreferences");
  return {
    ...apps,
    stored: { get: (key: string) => layoutStorage.getItem(key) },
    mode: () => apps.currentWorkspaceAppMode(),
    rendered: () => apps.effectiveWorkspaceAppMode(),
  };
}

describe("workspace chat column layout state", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.doUnmock("./useWorkspaceAppEntries");
  });

  it("uses the open column default without recording a user choice", async () => {
    const app = await boot();
    expect(app.rendered()).toBe("panel");
    expect(app.stored.get(MODE_KEY)).toBeNull();
  });

  it("keeps the saved choice when a launch path reveals the column", async () => {
    const app = await boot("fullPage");
    expect(app.rendered()).toBe("fullPage");
    app.applyWorkspaceAppMode("panel");
    // The reveal may show the column for this launch, but the saved choice is what the next launch restores.
    expect(app.stored.get(MODE_KEY)).toBe("fullPage");
  });

  it("allows a temporary reveal without a startup timer or changing the saved choice", async () => {
    const app = await boot("fullPage");
    app.applyWorkspaceAppMode("panel");
    expect(app.rendered()).toBe("panel");
    expect(app.stored.get(MODE_KEY)).toBe("fullPage");
  });

  it("remembers a choice made with the pane control", async () => {
    const app = await boot("fullPage");
    app.setWorkspaceAppMode("panel");
    expect(app.rendered()).toBe("panel");
    expect(app.stored.get(MODE_KEY)).toBe("panel");
  });

  it("applies a new explicit choice immediately", async () => {
    const app = await boot("fullPage");
    app.setWorkspaceAppMode("panel");
    expect(app.rendered()).toBe("panel");
    expect(app.rendered()).toBe("panel");
    expect(app.stored.get(MODE_KEY)).toBe("panel");
  });

  it("restores an open column saved by the person", async () => {
    const app = await boot("panel");
    expect(app.rendered()).toBe("panel");
    expect(app.stored.get(MODE_KEY)).toBe("panel");
  });

  it("restores a dismissed chat column after the app is reopened", async () => {
    const first = await boot();
    first.setWorkspaceAppMode("fullPage");
    expect(first.stored.get(MODE_KEY)).toBe("fullPage");

    const reopened = await boot("fullPage");
    expect(reopened.rendered()).toBe("fullPage");
  });
});
