import type { AppIntentRouteResult } from "@t3tools/contracts/agentNativeApps";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { WORKSPACE_APP_STALE_WRITE_NOTE } from "./workspaceAppScreen";
import {
  FIRST_PAINT_SCRIPT,
  FIRST_PAINT_TIMEOUT_MS,
  landingUrl,
  probeGuestFirstPaint,
  retryTarget,
  urlOnDeployment,
  type CachedWorkspaceApp,
} from "./WorkspaceApps";
import {
  DESKTOP_ORIGIN_ALLOWLIST,
  DESKTOP_WORKSPACES,
  desktopWorkspaces,
  appSessionProfileId,
  encodeAppProfileId,
  resolveWorkspaceApps,
  shellAppKey,
  connectedWorkspaceId,
  type ShellAppEntry,
} from "./appProfile";
import {
  judgeWorkspaceAppRead,
  WORKSPACE_APP_LOAD_WAIT_MS,
  WORKSPACE_APP_PARTIAL_NOTE,
  WORKSPACE_APP_SHOW_SETTLE_MS,
} from "./workspaceAppPaneRead";

vi.mock("react", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react")>();
  return {
    ...actual,
    useSyncExternalStore: <T>(
      _subscribe: (onStoreChange: () => void) => () => void,
      getSnapshot: () => T,
    ): T => getSnapshot(),
  };
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.doUnmock("./useWorkspaceAppEntries");
  vi.doUnmock("./workspaceAppUiCapability");
});

async function setup(
  close?: () => Promise<boolean>,
  seed?: { key: string; value: string },
  native?: Record<string, unknown>,
  { relaunch = false }: { relaunch?: boolean } = {},
) {
  vi.resetModules();
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => new Response(null, { status: 404 })),
  );
  const stored = new Map<string, string>();
  if (seed) stored.set(seed.key, seed.value);
  vi.stubGlobal("window", {
    localStorage: {
      getItem: (key: string) => stored.get(key) ?? null,
      setItem: (key: string, value: string) => stored.set(key, value),
      removeItem: (key: string) => stored.delete(key),
    },
    sessionStorage: sessionStorageFor(relaunch),
  });
  vi.stubGlobal(
    "desktopBridge",
    native ? { native } : close ? { native: { closeWorkspaceApps: close } } : undefined,
  );
  const apps = await import("./WorkspaceApps");
  const entries = resolveWorkspaceApps(desktopWorkspaces(), DESKTOP_ORIGIN_ALLOWLIST).entries;
  const { layoutStorage } = await import("./layoutPreferences");
  const selection = () => layoutStorage.getItem("agent-native.workspace-app") ?? undefined;
  return { ...apps, entries, selection };
}

/** A reload keeps the window's sessionStorage; a relaunch starts with it empty. */
function sessionStorageFor(relaunch: boolean) {
  const session = new Map<string, string>(
    relaunch ? [] : [["agent-native.workspace-app.window", "1"]],
  );
  return {
    getItem: (key: string) => session.get(key) ?? null,
    setItem: (key: string, value: string) => session.set(key, value),
  };
}

describe("workspace app first-paint readiness", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("confirms a buffered first paint from the guest without waiting", async () => {
    const executeJavaScript = vi.fn(async () => true);
    await expect(
      probeGuestFirstPaint({ executeJavaScript }, { isCurrent: () => true }),
    ).resolves.toBe("painted");
    expect(executeJavaScript).toHaveBeenCalledWith(FIRST_PAINT_SCRIPT, false);
  });

  it("waits for a paint that lands after DOM readiness", async () => {
    let resolvePaint!: (value: boolean) => void;
    const executeJavaScript = vi.fn(
      () =>
        new Promise<boolean>((resolve) => {
          resolvePaint = resolve;
        }),
    );
    const pending = probeGuestFirstPaint({ executeJavaScript }, { isCurrent: () => true });
    resolvePaint(true);
    await expect(pending).resolves.toBe("painted");
  });

  it("reports unsupported instead of faking readiness without executeJavaScript", async () => {
    await expect(probeGuestFirstPaint({}, { isCurrent: () => true })).resolves.toBe("unsupported");
  });

  it("times out a guest that reports readiness but never paints", async () => {
    vi.useFakeTimers();
    const executeJavaScript = vi.fn(() => new Promise<boolean>(() => {}));
    const pending = probeGuestFirstPaint({ executeJavaScript }, { isCurrent: () => true });
    await vi.advanceTimersByTimeAsync(FIRST_PAINT_TIMEOUT_MS);
    await expect(pending).resolves.toBe("timeout");
  });

  it("surfaces a guest rejection and discards a late paint after the attempt moved on", async () => {
    await expect(
      probeGuestFirstPaint(
        {
          executeJavaScript: async () => {
            throw new Error("guest detached");
          },
        },
        { isCurrent: () => true },
      ),
    ).resolves.toBe("error");

    let current = true;
    let resolvePaint!: (value: boolean) => void;
    const pending = probeGuestFirstPaint(
      {
        executeJavaScript: () =>
          new Promise<boolean>((resolve) => {
            resolvePaint = resolve;
          }),
      },
      { isCurrent: () => current },
    );
    current = false;
    resolvePaint(true);
    await expect(pending).resolves.toBe("stale");
  });
});

describe("workspace selection close protection", () => {
  it("keeps Back and Forward out of chat history while the selected guest is attaching", async () => {
    const app = await setup();
    await app.openWorkspaceApp(app.entries[1]!, "panel");
    vi.stubGlobal("HTMLElement", EventTarget);
    vi.stubGlobal("document", { activeElement: null, querySelectorAll: () => [] });
    expect(app.navigateWorkspaceAppHistory("back")).toBe(true);
    expect(app.navigateWorkspaceAppHistory("forward")).toBe(true);
    app.hideWorkspaceApp();
    expect(app.navigateWorkspaceAppHistory("back")).toBe(false);
    expect(app.navigateWorkspaceAppHistory("forward")).toBe(false);
  });

  it("preserves browser-only close and switch behavior", async () => {
    const app = await setup();
    await app.openWorkspaceApp(app.entries[0]!);
    await app.openWorkspaceApp(app.entries[1]!);
    expect(app.selection()).toBe(JSON.stringify(["beta", "calendar"]));
    await app.closeWorkspaceApp();
    expect(app.selection()).toBeUndefined();
  });

  it("keeps the current selection when the native page vetoes close or switching", async () => {
    const app = await setup(async () => false);
    await app.openWorkspaceApp(app.entries[0]!);
    await app.openWorkspaceApp(app.entries[1]!);
    await app.closeWorkspaceApp();
    expect(app.selection()).toBe(JSON.stringify(["beta", "mail"]));
  });

  it("does not apply an older switch after a newer intent", async () => {
    const resolves: ((value: boolean) => void)[] = [];
    const app = await setup(() => new Promise((resolve) => resolves.push(resolve)));
    await app.openWorkspaceApp(app.entries[0]!);
    const older = app.openWorkspaceApp(app.entries[1]!);
    const latest = app.openWorkspaceApp(app.entries[2]!);
    resolves[1]!(true);
    await latest;
    resolves[0]!(true);
    await older;
    expect(app.selection()).toBe(JSON.stringify(["beta", "content"]));
  });

  it("fails closed when a desktop bridge exists but its close API is unavailable", async () => {
    const app = await setup();
    vi.stubGlobal("desktopBridge", { native: {} });
    await app.openWorkspaceApp(app.entries[0]!);
    await app.closeWorkspaceApp();
    expect(app.selection()).toBe(JSON.stringify(["beta", "mail"]));
  });
});

describe("sticky chat-beside-app layout", () => {
  it("keeps the chat open when a shortcut opens another app", async () => {
    const app = await setup();
    await app.openWorkspaceApp(app.entries[0]!, "panel");
    expect(app.currentWorkspaceAppMode()).toBe("panel");
    // An app shortcut opens with no explicit mode: the sticky layout must win.
    await app.openWorkspaceApp(app.entries[1]!);
    expect(app.currentWorkspaceAppMode()).toBe("panel");
  });

  it("keeps the chat closed when a shortcut opens another app", async () => {
    const app = await setup();
    await app.openWorkspaceApp(app.entries[0]!, "fullPage");
    await app.openWorkspaceApp(app.entries[1]!);
    expect(app.currentWorkspaceAppMode()).toBe("fullPage");
  });

  it("persists the choice so a restart keeps it", async () => {
    const app = await setup();
    await app.openWorkspaceApp(app.entries[0]!, "panel");
    // Re-import the module with the same storage, exactly like a relaunch.
    vi.resetModules();
    const relaunched = await import("./WorkspaceApps");
    expect(relaunched.currentWorkspaceAppMode()).toBe("panel");
  });

  it("still honors an explicit mode from the layout control", async () => {
    const app = await setup();
    await app.openWorkspaceApp(app.entries[0]!, "panel");
    await app.openWorkspaceApp(app.entries[0]!, "fullPage");
    expect(app.currentWorkspaceAppMode()).toBe("fullPage");
  });
});

describe("workspace app per-guest cache", () => {
  const perGuestNative = (overrides: Record<string, unknown> = {}) => ({
    closeWorkspaceApps: vi.fn(async () => true),
    closeWorkspaceApp: vi.fn(async () => true),
    onAppMemoryPressure: () => () => {},
    ...overrides,
  });

  async function preloadSetup() {
    const app = await setup(undefined, undefined, perGuestNative());
    const { layoutStorage } = await import("./layoutPreferences");
    const entries = ["mail", "calendar", "tasks", "merge", "design", "clips"].map((id) =>
      app.entries.find((entry) => entry.appId === id)!,
    );
    layoutStorage.setItem(
      "agent-native:recent-workspace-apps:v1",
      JSON.stringify(entries.map(shellAppKey)),
    );
    const events = new EventTarget();
    const idle = new Map<number, IdleRequestCallback>();
    let idleId = 0;
    Object.assign(window, {
      addEventListener: events.addEventListener.bind(events),
      removeEventListener: events.removeEventListener.bind(events),
      setTimeout,
      clearTimeout,
      requestIdleCallback: (callback: IdleRequestCallback) => {
        idle.set(++idleId, callback);
        return idleId;
      },
      cancelIdleCallback: (id: number) => idle.delete(id),
    });
    vi.stubGlobal("document", {
      readyState: "complete",
      visibilityState: "visible",
      addEventListener: events.addEventListener.bind(events),
      removeEventListener: events.removeEventListener.bind(events),
    });
    return { app, events, idle };
  }

  it("preloads the six most recently used apps only on staggered idle callbacks without selecting one", async () => {
    const { app, idle } = await preloadSetup();
    vi.useFakeTimers();
    window.setTimeout = setTimeout;
    window.clearTimeout = clearTimeout;
    try {
      const stop = app.startWorkspaceAppPreload();
      expect(app.useWorkspaceAppCache()).toHaveLength(0);
      for (let count = 1; count <= 6; count++) {
        vi.advanceTimersByTime(1500);
        expect(app.useWorkspaceAppCache()).toHaveLength(count - 1);
        const [id, callback] = [...idle][0]!;
        idle.delete(id);
        callback({ didTimeout: false, timeRemaining: () => 50 });
        expect(app.useWorkspaceAppCache()).toHaveLength(count);
        expect(app.useWorkspaceApp()).toBeNull();
        expect(app.selection()).toBeUndefined();
      }
      expect(app.useWorkspaceAppCache().map((item) => item.entry.appId)).toEqual([
        "clips",
        "design",
        "merge",
        "tasks",
        "calendar",
        "mail",
      ]);
      expect(vi.getTimerCount()).toBe(0);
      stop();
      const retained = app.useWorkspaceAppCache()[0];
      await app.openWorkspaceApp(app.entries[0]!);
      expect(app.useWorkspaceAppCache().at(-1)?.guestId).toBe(retained?.guestId);

      app.startWorkspaceAppPreload();
      vi.advanceTimersByTime(1500);
      await app.openWorkspaceApp(app.entries[1]!);
      expect(idle.size).toBe(0);
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it("warms the first eight saved pins together at startup even after an early open", async () => {
    const { app, events, idle } = await preloadSetup();
    const { setPinnedApps } = await import("./connectedWorkspaces");
    const { applyDispatchCatalog, workspaceAppEntries } = await import("./useWorkspaceAppEntries");
    applyDispatchCatalog([
      ...workspaceAppEntries().map((entry) => ({
        path: new URL(entry.url).pathname,
        name: entry.displayName,
      })),
      { path: "/fixture-app", name: "Fixture app" },
      { path: "/another-fixture", name: "Another fixture" },
    ]);
    const pins = workspaceAppEntries().slice(-10).reverse();
    expect(pins).toHaveLength(10);
    setPinnedApps(pins);
    vi.useFakeTimers();
    window.setTimeout = setTimeout;
    window.clearTimeout = clearTimeout;
    try {
      const stop = app.startWorkspaceAppPreload();
      events.dispatchEvent(new Event("pointerdown"));
      await app.openWorkspaceApp(pins[2]!);
      vi.advanceTimersByTime(1499);
      expect(idle.size).toBe(0);
      expect(app.useWorkspaceAppCache()).toHaveLength(1);
      vi.advanceTimersByTime(1);
      [...idle.values()][0]!({ didTimeout: false, timeRemaining: () => 50 });
      expect(new Set(app.useWorkspaceAppCache().map(({ entry }) => shellAppKey(entry)))).toEqual(
        new Set(pins.slice(0, 8).map(shellAppKey)),
      );
      expect(app.selection()).toBe(shellAppKey(pins[2]!));
      stop();
    } finally {
      vi.useRealTimers();
    }
  });

  it.each(["open", "environment", "memory", "input", "unmount"])(
    "cancels queued preloads on %s without disturbing retained guests",
    async (reason) => {
      const { app, events, idle } = await preloadSetup();
      vi.useFakeTimers();
      window.setTimeout = setTimeout;
      window.clearTimeout = clearTimeout;
      try {
        const stop = app.startWorkspaceAppPreload();
        vi.advanceTimersByTime(1500);
        if (reason === "open") await app.openWorkspaceApp(app.entries[3]!);
        if (reason === "environment")
          app.setWorkspaceAppEnvironment(
            "next" as NonNullable<Parameters<typeof app.setWorkspaceAppEnvironment>[0]>,
          );
        if (reason === "memory") await app.evictHiddenWorkspaceApps();
        if (reason === "input") events.dispatchEvent(new Event("pointerdown"));
        if (reason === "unmount") stop();
        expect(idle.size).toBe(0);
        expect(vi.getTimerCount()).toBe(0);
        expect(app.useWorkspaceAppCache()).toHaveLength(reason === "open" ? 1 : 0);
      } finally {
        vi.useRealTimers();
      }
    },
  );

  it("waits for window visibility and never evicts a guest to preload", async () => {
    const { app, events, idle } = await preloadSetup();
    Object.assign(document, { visibilityState: "hidden" });
    vi.useFakeTimers();
    window.setTimeout = setTimeout;
    window.clearTimeout = clearTimeout;
    try {
      const stop = app.startWorkspaceAppPreload();
      expect(vi.getTimerCount()).toBe(0);
      Object.assign(document, { visibilityState: "visible" });
      events.dispatchEvent(new Event("visibilitychange"));
      vi.advanceTimersByTime(1500);
      expect(idle.size).toBe(1);
      stop();
      for (const entry of app.entries.slice(0, 6)) await app.openWorkspaceApp(entry);
      const before = app.useWorkspaceAppCache();
      app.startWorkspaceAppPreload();
      expect(vi.getTimerCount()).toBe(0);
      expect(app.useWorkspaceAppCache()).toBe(before);
      expect(idle.size).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it("retains opened guests and switches without close IPC", async () => {
    const closeAll = vi.fn(async () => true);
    const closeGuest = vi.fn(async () => true);
    const app = await setup(
      undefined,
      undefined,
      perGuestNative({ closeWorkspaceApps: closeAll, closeWorkspaceApp: closeGuest }),
    );
    await app.openWorkspaceApp(app.entries[0]!);
    await app.openWorkspaceApp(app.entries[1]!);
    await app.openWorkspaceApp(app.entries[0]!);
    const { setWorkspaceAppUrlOverrides } = await import("./useWorkspaceAppEntries");
    const mail = app.entries[0]!;
    app.registerWorkspaceAppGuest(mail, 42);
    const customUrl = "https://c-012345abcdef--agent-native-labs-workspace.netlify.app/mail-2";
    setWorkspaceAppUrlOverrides(new Map([[mail.profileId, customUrl]]));
    expect(app.useWorkspaceApp()?.url).toBe(customUrl);
    expect(app.useWorkspaceAppCache().at(-1)).toMatchObject({
      guestId: 42,
      entry: { profileId: mail.profileId, url: customUrl },
    });
    setWorkspaceAppUrlOverrides(new Map());
    expect(app.useWorkspaceApp()?.url).toBe(mail.url);
    expect(app.useWorkspaceAppCache().at(-1)?.guestId).toBe(42);
    expect(app.selection()).toBe(JSON.stringify(["beta", "mail"]));
    expect(closeAll).not.toHaveBeenCalled();
    expect(closeGuest).not.toHaveBeenCalled();
    expect(app.useWorkspaceAppCache().map((cached) => cached.entry.appId)).toEqual([
      "calendar",
      "mail",
    ]);
  });

  it("refuses a new app when a hidden guest vetoes eviction", async () => {
    const closeGuest = vi.fn(async () => false);
    const app = await setup(
      undefined,
      undefined,
      perGuestNative({ closeWorkspaceApp: closeGuest }),
    );
    for (let index = 0; index < 6; index += 1) {
      const entry = app.entries[index]!;
      await app.openWorkspaceApp(entry);
      app.registerWorkspaceAppGuest(entry, 100 + index);
    }
    const before = app.useWorkspaceAppCache().map((cached) => cached.entry.appId);
    expect(before).toHaveLength(6);
    await app.openWorkspaceApp(app.entries[6]!);
    expect(closeGuest).toHaveBeenCalled();
    expect(app.useWorkspaceAppCache().map((cached) => cached.entry.appId)).toEqual(before);
    expect(app.selection()).toBe(JSON.stringify(["beta", app.entries[5]!.appId]));
    expect(app.useWorkspaceAppError()).toBe("The app could not be closed, so it remains open.");
  });

  it("closes the selected guest only through the per-guest veto", async () => {
    const closeGuest = vi.fn(async () => true);
    const app = await setup(
      undefined,
      undefined,
      perGuestNative({ closeWorkspaceApp: closeGuest }),
    );
    await app.openWorkspaceApp(app.entries[0]!);
    app.registerWorkspaceAppGuest(app.entries[0]!, 7);
    await app.closeWorkspaceApp();
    expect(closeGuest).toHaveBeenCalledWith(7);
    expect(app.selection()).toBeUndefined();
    expect(app.useWorkspaceAppCache()).toHaveLength(0);
  });

  it("reports a vetoed close without telling the user to save", async () => {
    const closeGuest = vi.fn(async () => false);
    const app = await setup(
      undefined,
      undefined,
      perGuestNative({ closeWorkspaceApp: closeGuest }),
    );
    await app.openWorkspaceApp(app.entries[0]!);
    app.registerWorkspaceAppGuest(app.entries[0]!, 7);
    await app.closeWorkspaceApp();
    expect(closeGuest).toHaveBeenCalledWith(7);
    expect(app.useWorkspaceAppCache()).toHaveLength(1);
    expect(app.useWorkspaceAppError()).toBe("The app could not be closed, so it remains open.");
  });

  it("a retained switch supersedes an older capacity request", async () => {
    let finish!: (closed: boolean) => void;
    const closeGuest = vi.fn(
      () =>
        new Promise<boolean>((resolve) => {
          finish = resolve;
        }),
    );
    const app = await setup(
      undefined,
      undefined,
      perGuestNative({ closeWorkspaceApp: closeGuest }),
    );
    for (let index = 0; index < 6; index++) {
      await app.openWorkspaceApp(app.entries[index]!);
      app.registerWorkspaceAppGuest(app.entries[index]!, 100 + index);
    }
    const opening = app.openWorkspaceApp(app.entries[6]!);
    await app.openWorkspaceApp(app.entries[5]!);
    finish(true);
    await opening;
    expect(app.selection()).toBe(JSON.stringify(["beta", app.entries[5]!.appId]));
    expect(
      app.useWorkspaceAppCache().some((item) => item.entry.appId === app.entries[6]!.appId),
    ).toBe(false);
  });

  it("waits for retirement before reopening a tab being evicted", async () => {
    let finish!: (closed: boolean) => void;
    const closeGuest = vi.fn(
      () =>
        new Promise<boolean>((resolve) => {
          finish = resolve;
        }),
    );
    const app = await setup(
      undefined,
      undefined,
      perGuestNative({ closeWorkspaceApp: closeGuest }),
    );
    await app.openWorkspaceApp(app.entries[0]!);
    app.registerWorkspaceAppGuest(app.entries[0]!, 7);
    await app.openWorkspaceApp(app.entries[1]!);
    app.registerWorkspaceAppGuest(app.entries[1]!, 8);
    const eviction = app.evictHiddenWorkspaceApps();
    const reopening = app.openWorkspaceApp(app.entries[0]!);
    expect(app.selection()).toBe(JSON.stringify(["beta", "calendar"]));
    finish(true);
    await eviction;
    await reopening;
    expect(app.selection()).toBe(JSON.stringify(["beta", "mail"]));
    expect(
      app.useWorkspaceAppCache().find((item) => item.entry.appId === "mail")?.guestId,
    ).toBeNull();
    expect(closeGuest).toHaveBeenCalledExactlyOnceWith(7);
  });

  it("keeps vetoed state in its original environment instead of rebinding the guest", async () => {
    const closeGuest = vi.fn(async () => false);
    const app = await setup(
      undefined,
      undefined,
      perGuestNative({ closeWorkspaceApp: closeGuest }),
    );
    app.setWorkspaceAppEnvironment("first" as Parameters<typeof app.setWorkspaceAppEnvironment>[0]);
    await app.openWorkspaceApp(app.entries[0]!);
    app.registerWorkspaceAppGuest(app.entries[0]!, 7);
    app.setWorkspaceAppEnvironment(
      "second" as Parameters<typeof app.setWorkspaceAppEnvironment>[0],
    );
    await app.openWorkspaceApp(app.entries[0]!);
    expect(app.useWorkspaceApp()).toBeNull();
    expect(app.useWorkspaceAppError()).toBe(
      "This app is still open in another desktop connection.",
    );
    expect(app.useWorkspaceAppCache()[0]?.environmentId).toBe("first");
    expect(app.useWorkspaceAppCache()[0]?.guestId).toBe(7);
    expect(closeGuest).toHaveBeenCalledExactlyOnceWith(7);
    app.setWorkspaceAppEnvironment("first" as Parameters<typeof app.setWorkspaceAppEnvironment>[0]);
    await app.openWorkspaceApp(app.entries[0]!);
    expect(app.selection()).toBe(JSON.stringify(["beta", "mail"]));
    expect(closeGuest).toHaveBeenCalledOnce();
  });

  it("does not evict an unattached guest without the native close guard", async () => {
    const closeGuest = vi.fn(async () => true);
    const app = await setup(
      undefined,
      undefined,
      perGuestNative({ closeWorkspaceApp: closeGuest }),
    );
    for (const entry of app.entries.slice(0, 6)) await app.openWorkspaceApp(entry);
    await app.openWorkspaceApp(app.entries[6]!);
    expect(app.useWorkspaceAppCache()).toHaveLength(6);
    expect(app.selection()).toBe(JSON.stringify(["beta", app.entries[5]!.appId]));
    expect(closeGuest).not.toHaveBeenCalled();
  });

  it("reopens a guest destroyed before another tab vetoes window closure", async () => {
    const app = await setup(undefined, undefined, perGuestNative());
    await app.openWorkspaceApp(app.entries[0]!);
    app.registerWorkspaceAppGuest(app.entries[0]!, 7);
    await app.openWorkspaceApp(app.entries[1]!);
    app.registerWorkspaceAppGuest(app.entries[1]!, 8);
    app.forgetWorkspaceAppGuest(7);
    expect(app.useWorkspaceAppCache().map((item) => item.guestId)).toEqual([8]);
    expect(app.selection()).toBe(JSON.stringify(["beta", "calendar"]));
    await app.openWorkspaceApp(app.entries[0]!);
    expect(app.selection()).toBe(JSON.stringify(["beta", "mail"]));
    expect(
      app.useWorkspaceAppCache().find((item) => item.entry.appId === "mail")?.guestId,
    ).toBeNull();
    app.forgetWorkspaceAppGuest(7);
    expect(app.selection()).toBe(JSON.stringify(["beta", "mail"]));
    expect(app.useWorkspaceAppCache()).toHaveLength(2);
  });

  it("keeps the least-recently-used list bounded and protected entries safe", async () => {
    const { nextCacheEviction, touchCachedApp } = await import("./WorkspaceApps");
    const entries = resolveWorkspaceApps(DESKTOP_WORKSPACES, DESKTOP_ORIGIN_ALLOWLIST).entries;
    let cache: CachedWorkspaceApp[] = entries
      .slice(0, 7)
      .map((entry, index) => ({ entry, guestId: index, lastUsed: index }));
    expect(nextCacheEviction(cache, new Set())?.entry.appId).toBe(entries[0]!.appId);
    cache = touchCachedApp(cache, entries[0]!, 99);
    expect(cache.at(-1)?.entry.appId).toBe(entries[0]!.appId);
    expect(nextCacheEviction(cache, new Set([shellAppKey(entries[1]!)]))?.entry.appId).toBe(
      entries[2]!.appId,
    );
    expect(nextCacheEviction(cache.slice(0, 5), new Set())).toBeNull();
  });
});

describe("workspace selection upgrade compatibility", () => {
  const storageKey = "agent-native.workspace-app";
  const findEntry = (entries: readonly ShellAppEntry[], appId: string) =>
    entries.find((entry) => entry.workspaceId === "beta" && entry.appId === appId)!;

  it("boots from seeded localStorage using the current catalog entry", async () => {
    const app = await setup(undefined, {
      key: storageKey,
      value: JSON.stringify(["beta", "mail"]),
    });
    const currentMail = findEntry(app.entries, "mail");
    const selected = app.useWorkspaceApp();
    expect(selected?.workspaceId).toBe("beta");
    expect(selected?.appId).toBe("mail");
    expect(selected?.url).toBe(currentMail.url);
    expect(selected?.url).toBe("https://labs.agent-native.com/mail-2");
    expect(selected?.profileId).toBe(currentMail.profileId);
    expect(appSessionProfileId(selected!.profileId)).toBe(
      encodeAppProfileId("beta", "labs-session"),
    );
    expect(app.selection()).toBe(JSON.stringify(["beta", "mail"]));
  });

  it("canonicalizes a stale descriptor to the current catalog entry", async () => {
    const app = await setup(undefined, {
      key: storageKey,
      value: JSON.stringify(["beta", "mail"]),
    });
    const currentMail = findEntry(app.entries, "mail");
    const staleMail = {
      ...currentMail,
      url: "https://beta.mail-2.agent-native.com/mail",
      profileId: "stale-profile",
    };

    expect(app.useWorkspaceApp()?.url).toBe(currentMail.url);
    await app.closeWorkspaceApp();
    expect(app.useWorkspaceApp()).toBeNull();
    await app.openWorkspaceApp(staleMail);

    const selected = app.useWorkspaceApp();
    expect(selected?.workspaceId).toBe("beta");
    expect(selected?.appId).toBe("mail");
    expect(selected?.url).toBe(currentMail.url);
    expect(selected?.url).toBe("https://labs.agent-native.com/mail-2");
    expect(selected?.url).not.toBe(staleMail.url);
    expect(selected?.profileId).toBe(currentMail.profileId);
    expect(appSessionProfileId(selected!.profileId)).toBe(
      encodeAppProfileId("beta", "labs-session"),
    );
    expect(selected?.profileId).not.toBe(staleMail.profileId);
    expect(app.selection()).toBe(JSON.stringify(["beta", "mail"]));
  });

  it("uses current Calendar and Content entries from seeded localStorage", async () => {
    for (const appId of ["calendar", "content"]) {
      const app = await setup(undefined, {
        key: storageKey,
        value: JSON.stringify(["beta", appId]),
      });
      const currentEntry = findEntry(app.entries, appId);
      const selected = app.useWorkspaceApp();
      expect(selected?.workspaceId).toBe("beta");
      expect(selected?.appId).toBe(appId);
      expect(selected?.url).toBe(currentEntry.url);
      expect(selected?.url).toBe(
        `https://labs.agent-native.com/${appId === "calendar" ? "calendar-2" : "content-2"}`,
      );
      expect(selected?.profileId).toBe(currentEntry.profileId);
      expect(appSessionProfileId(selected!.profileId)).toBe(
        encodeAppProfileId("beta", "labs-session"),
      );
      expect(app.selection()).toBe(JSON.stringify(["beta", appId]));
    }
  });
});

it("only reports a visible connected Notes guest on the local environment", async () => {
  const app = await setup();
  const { EnvironmentId } = await import("@t3tools/contracts/baseSchemas");
  const { connectWorkspace } = await import("./connectedWorkspaces");
  const { reportWorkspaceAccount } = await import("./workspaceAccount");
  const { workspaceAppLinkEntries } = await import("./useWorkspaceAppEntries");
  const origin = "https://workspace.example";
  const workspaceId = connectedWorkspaceId(origin);
  connectWorkspace({
    origin,
    workspaceId,
    displayName: "Example",
    apps: [
      {
        appId: "notes",
        displayName: "Notes",
        origin,
        startPath: "/notes",
        source: "workspace-app",
        capabilities: ["preview"],
      },
    ],
  });
  const entry = workspaceAppLinkEntries().find(
    (row) => row.workspaceId === workspaceId && row.appId === "notes",
  )!;
  app.setWorkspaceAppEnvironment(EnvironmentId.make("local"));
  await app.openWorkspaceApp(entry);
  reportWorkspaceAccount(origin, "alpha");
  let hidden = false;
  const guest = {
    getURL: () => entry.url,
    checkVisibility: () => true,
    closest: () => (hidden ? {} : null),
  };
  vi.stubGlobal("document", {
    querySelectorAll: () => [
      {
        dataset: { workspaceApp: shellAppKey(entry), workspaceAppEnvironment: "local" },
        querySelector: () => guest,
      },
    ],
  });
  expect(app.activeWorkspaceNotes("local")).toMatchObject({
    appId: workspaceId + ":notes",
    account: "alpha",
  });
  expect(app.activeWorkspaceNotes("remote")).toBeUndefined();
  hidden = true;
  expect(app.activeWorkspaceNotes("local")).toBeUndefined();
  hidden = false;
  reportWorkspaceAccount(origin, null);
  expect(app.activeWorkspaceNotes("local")).toBeUndefined();
});

it("retains vetoed dynamic guests when the catalog is temporarily unavailable", async () => {
  const defaults = resolveWorkspaceApps(DESKTOP_WORKSPACES, DESKTOP_ORIGIN_ALLOWLIST).entries;
  const dynamic: ShellAppEntry = {
    ...defaults[0]!,
    workspaceId: "local-space",
    appId: "local-app",
    profileId: "local-profile",
    url: "http://127.0.0.1:4173/",
  };
  let rows: readonly ShellAppEntry[] = [...defaults, dynamic];
  let changed!: () => void;
  vi.doMock("./useWorkspaceAppEntries", () => ({
    workspaceAppEntries: () => rows,
    workspaceAppLinkEntries: () => rows,
    subscribeWorkspaceApps: (listener: () => void) => {
      changed = listener;
      return () => {};
    },
  }));
  const closeGuest = vi.fn(async () => false);
  const app = await setup(undefined, undefined, { closeWorkspaceApp: closeGuest });
  await app.openWorkspaceApp(dynamic);
  app.registerWorkspaceAppGuest(dynamic, 7);
  rows = defaults;
  changed();
  await Promise.resolve();
  await Promise.resolve();
  expect(app.useWorkspaceApp()).toBeNull();
  expect(app.selection()).toBe(shellAppKey(dynamic));
  expect(
    app.useWorkspaceAppCache().find((cached) => cached.entry.appId === "local-app")?.guestId,
  ).toBe(7);
  expect(closeGuest).toHaveBeenCalledExactlyOnceWith(7);
  rows = [...defaults, dynamic];
  changed();
  expect(app.useWorkspaceApp()?.appId).toBe("local-app");
});

it("restores a persisted dynamic selection when its catalog arrives", async () => {
  const defaults = resolveWorkspaceApps(DESKTOP_WORKSPACES, DESKTOP_ORIGIN_ALLOWLIST).entries;
  const dynamic: ShellAppEntry = {
    ...defaults[0]!,
    workspaceId: "local-space",
    appId: "local-app",
    profileId: "local-profile",
    url: "http://127.0.0.1:4173/",
  };
  let rows: readonly ShellAppEntry[] = defaults;
  let changed!: () => void;
  vi.doMock("./useWorkspaceAppEntries", () => ({
    workspaceAppEntries: () => rows,
    workspaceAppLinkEntries: () => rows,
    subscribeWorkspaceApps: (listener: () => void) => {
      changed = listener;
      return () => {};
    },
  }));
  const app = await setup(
    undefined,
    { key: "agent-native.workspace-app", value: JSON.stringify(["local-space", "local-app"]) },
    { closeWorkspaceApp: async () => true },
  );
  expect(app.useWorkspaceApp()).toBeNull();
  rows = [...defaults, dynamic];
  changed();
  expect(app.useWorkspaceApp()?.appId).toBe("local-app");
  expect(app.useWorkspaceAppCache().map((item) => item.entry.appId)).toEqual(["local-app"]);
});

it.each([
  { relaunch: true, restored: false },
  { relaunch: false, restored: true },
])("relaunch=$relaunch brings the open app back: $restored", async ({ relaunch, restored }) => {
  const mail = resolveWorkspaceApps(desktopWorkspaces(), DESKTOP_ORIGIN_ALLOWLIST).entries[0]!;
  const app = await setup(
    undefined,
    { key: "agent-native.workspace-app", value: shellAppKey(mail) },
    undefined,
    { relaunch },
  );
  expect(app.useWorkspaceApp()?.appId ?? null).toBe(restored ? mail.appId : null);
});

it("surfaces a synchronous detached-guest paint bridge failure", async () => {
  await expect(
    probeGuestFirstPaint(
      {
        executeJavaScript: () => {
          throw new Error("Guest is detached");
        },
      },
      { isCurrent: () => true },
    ),
  ).resolves.toBe("error");
});

describe("revealing the chat beside an app", () => {
  it("switches a full-page app to the split layout, so an opened chat is actually visible", async () => {
    // QA-zero row 53: with an app full-page and the chat closed, selecting a thread changed only the
    // route; the app kept the width and the chat never appeared.
    const app = await setup();
    await app.openWorkspaceApp(app.entries[0]!);
    await app.openWorkspaceApp(app.entries[1]!, "fullPage");
    expect(app.currentWorkspaceAppMode()).toBe("fullPage");
    expect(app.revealWorkspaceAppChat()).toBe(true);
    expect(app.currentWorkspaceAppMode()).toBe("panel");
  });

  it("reports nothing to do when no app is open", async () => {
    const app = await setup();
    expect(app.revealWorkspaceAppChat()).toBe(false);
  });
});

describe("held app decisions", () => {
  it.each([
    ["exact path", "/mcp/approvals/", "", true],
    ["connected workspace", "/mcp/approvals/", "", true],
    ["framework route", "/_agent-native/mcp/approvals/", "", true],
    ["framework route above base", "/_agent-native/mcp/approvals/", "", false],
    ["other framework prefix", "/_other/mcp/approvals/", "", false],
    ["extra prefix", "/other/mcp/approvals/", "", false],
    ["extra suffix", "/mcp/approvals/", "/extra", false],
    ["query", "/mcp/approvals/", "?decision=approve", false],
    ["query path", "/?next=/mcp/approvals/", "", false],
    ["fragment", "/mcp/approvals/", "#review", false],
    ["dot segment", "/other/../mcp/approvals/", "", false],
    ["encoded dot segment", "/other/%2e%2e/mcp/approvals/", "", false],
    ["encoded slash", "/mcp%2fapprovals/", "", false],
    ["double encoded slash", "/mcp%252fapprovals/", "", false],
    ["different host", "/mcp/approvals/", "", false],
    ["scheme downgrade", "/mcp/approvals/", "", false],
    ["userinfo", "/mcp/approvals/", "", false],
    ["empty userinfo", "/mcp/approvals/", "", false],
    ["different port", "/mcp/approvals/", "", false],
    ["wrong base", "/mcp/approvals/", "", false],
    ["encoded base slash", "/mcp/approvals/", "", false],
    ["encoded uuid slash", "/mcp/approvals/", "", false],
    ["single dot segment", "/./mcp/approvals/", "", false],
    ["encoded single dot segment", "/%2e/mcp/approvals/", "", false],
    ["whitespace", "/mcp/approvals/", "", false],
    ["uppercase uuid", "/mcp/approvals/", "", true],
    ["default port", "/mcp/approvals/", "", true],
    ["backslash", "/other\\..\\mcp/approvals/", "", false],
    ["malformed uuid", "/mcp/approvals/", "", false],
  ])("validates review URL before any fetch: %s", async (name, path, suffix, accepted) => {
    const { entries: initialEntries, decideWorkspaceAppApproval } = await setup();
    const entries = [...initialEntries];
    if (name === "connected workspace") {
      const { connectWorkspace } = await import("./connectedWorkspaces");
      const origin = "https://workspace.example";
      const workspaceId = connectedWorkspaceId(origin);
      connectWorkspace({
        origin,
        workspaceId,
        displayName: "Example",
        apps: [
          {
            appId: "mail",
            displayName: "Mail",
            origin,
            startPath: "/mail",
            source: "workspace-app",
            capabilities: ["preview"],
          },
        ],
      });
      const { workspaceAppEntries } = await import("./useWorkspaceAppEntries");
      entries[0] = workspaceAppEntries().find((entry) => entry.workspaceId === workspaceId)!;
    }
    const appUrl = entries[0]!.url.replace(/\/$/, "");
    let url = `${appUrl}${path}0c8e018d-7c52-41f4-8ae9-79e8532eaff0${suffix}`;
    if (name === "different host") url = url.replace(new URL(url).host, "foreign.invalid");
    if (name === "scheme downgrade") url = url.replace("https:", "http:");
    if (name === "userinfo") url = url.replace("://", "://person:password@");
    if (name === "empty userinfo") url = url.replace("://", "://@");
    if (name === "different port") url = url.replace(new URL(url).host, `${new URL(url).host}:444`);
    if (name === "framework route above base")
      url = `${new URL(appUrl).origin}${path}0c8e018d-7c52-41f4-8ae9-79e8532eaff0`;
    if (name === "wrong base")
      url = `${new URL(appUrl).origin}/other${path}0c8e018d-7c52-41f4-8ae9-79e8532eaff0`;
    if (name === "encoded base slash") url = url.replace("/mcp/", "%2f/mcp/");
    if (name === "encoded uuid slash") url = url.replace("0c8e018d", "%2f0c8e018d");
    if (name === "whitespace") url = ` ${url}`;
    if (name === "uppercase uuid")
      url = url.replace(
        "0c8e018d-7c52-41f4-8ae9-79e8532eaff0",
        "0C8E018D-7C52-41F4-8AE9-79E8532EAFF0",
      );
    if (name === "default port") url = url.replace(new URL(url).host, `${new URL(url).host}:443`);
    if (name === "malformed uuid")
      url = url.replace("0c8e018d-7c52-41f4-8ae9-79e8532eaff0", "-".repeat(36));
    const request = vi.fn(async (_url: string, init: RequestInit) => ({
      ok: true,
      json: async () => ({
        state: init.method === "POST" ? "approved" : "pending",
        csrfToken: "csrf",
      }),
    }));
    const executeJavaScript = vi.fn((script: string) =>
      new Function("fetch", "location", `return ${script}`)(request, {
        origin: new URL(appUrl).origin,
      }),
    );
    vi.stubGlobal("document", {
      querySelectorAll: () => [{ getURL: () => appUrl, executeJavaScript }],
    });
    if (accepted) {
      expect(
        await decideWorkspaceAppApproval(
          url,
          "approve",
          undefined,
          name === "connected workspace"
            ? `${entries[0]!.workspaceId}:${entries[0]!.appId}`
            : entries[0]!.appId,
        ),
      ).toBe("approved");
      expect(request).toHaveBeenCalledTimes(2);
      expect(request.mock.calls.every(([, init]) => init.redirect === "error")).toBe(true);
      expect(JSON.parse(request.mock.calls[1]![1].body as string)).toEqual({
        decision: "approve",
        csrfToken: "csrf",
      });
    } else {
      await expect(
        decideWorkspaceAppApproval(
          url,
          "approve",
          undefined,
          name === "connected workspace"
            ? `${entries[0]!.workspaceId}:${entries[0]!.appId}`
            : entries[0]!.appId,
        ),
      ).rejects.toThrow("Refused");
      expect(executeJavaScript).not.toHaveBeenCalled();
      expect(request).not.toHaveBeenCalled();
    }
  });

  it("does not fetch if the signed-in guest changed origin before execution", async () => {
    const { entries, decideWorkspaceAppApproval } = await setup();
    const appUrl = entries[0]!.url;
    const request = vi.fn();
    vi.stubGlobal("document", {
      querySelectorAll: () => [
        {
          getURL: () => appUrl,
          executeJavaScript: (script: string) =>
            new Function("fetch", "location", `return ${script}`)(request, {
              origin: "https://foreign.invalid",
            }),
        },
      ],
    });
    expect(
      await decideWorkspaceAppApproval(
        `${appUrl}/mcp/approvals/0c8e018d-7c52-41f4-8ae9-79e8532eaff0`,
        "approve",
        undefined,
        entries[0]!.appId,
      ),
    ).toBe("unavailable");
    expect(request).not.toHaveBeenCalled();
  });

  describe("shown reviews", () => {
    const id = "0c8e018d-7c52-41f4-8ae9-79e8532eaff0";
    const summary = {
      title: "Post message",
      recipients: [],
      fields: [{ label: "Text", value: "Hello" }],
      arguments: "stored",
      cut: false,
    };
    const held = async (first: unknown) => {
      const shell = await setup();
      const entry = shell.entries[0]!;
      const appUrl = entry.url.replace(/\/$/, "");
      let view = first;
      const request = vi.fn(async (_url: string, init: RequestInit) => ({
        ok: true,
        json: async () => (init.method === "POST" ? { state: "approved" } : view),
      }));
      vi.stubGlobal("document", {
        querySelectorAll: () => [
          {
            getURL: () => appUrl,
            executeJavaScript: (script: string) =>
              new Function("fetch", "location", `return ${script}`)(request, {
                origin: new URL(appUrl).origin,
              }),
          },
        ],
      });
      const url = `${appUrl}/mcp/approvals/${id}`;
      return {
        serve: (next: unknown) => {
          view = next;
        },
        posts: () => request.mock.calls.filter(([, init]) => init.method === "POST").length,
        read: () => shell.readWorkspaceAppReview(url, undefined, entry.appId),
        approve: (content: string) =>
          shell.approveShownWorkspaceAppReview(url, undefined, entry.appId, { content }),
      };
    };
    const pending = { id, state: "pending", csrfToken: "secret-token", summary };

    it("reads the notice and stored fields without the decision token", async () => {
      const app = await held({ ...pending, notice: "What it does" });
      const read = await app.read();
      expect(read).toMatchObject({
        status: "pending",
        notice: "What it does",
        fields: [{ label: "Text", value: "Hello" }],
      });
      expect(JSON.stringify(read)).not.toContain("secret-token");
      expect(app.posts()).toBe(0);
    });

    it("reads a blank notice as none and an empty stored call as no fields", async () => {
      const blank = { ...pending, notice: " \n", summary: { ...summary, fields: [] } };
      expect(await (await held(blank)).read()).toMatchObject({ notice: null, fields: null });
    });

    it("keeps the people a call reaches apart from its fields", async () => {
      const people = { ...summary, fields: [], recipients: ["a@example.com"] };
      expect(await (await held({ ...pending, summary: people })).read()).toMatchObject({
        recipients: ["a@example.com"],
        fields: [],
      });
    });

    it.each([
      ["another review's id", { ...pending, id: "1c8e018d-7c52-41f4-8ae9-79e8532eaff0" }],
      ["a notice that is not text", { ...pending, notice: { to: "x" } }],
      ["an unknown state", { ...pending, state: "new-state" }],
      ["no JSON object", null],
    ])("reports %s as unreadable", async (_case, view) => {
      expect(await (await held(view)).read()).toEqual({ status: "unreadable" });
    });

    it.each([
      ["notice", { ...pending, notice: "Something else" }],
      ["stored call", { ...pending, summary: { ...summary, fields: [] } }],
      ["id", { ...pending, id: "1c8e018d-7c52-41f4-8ae9-79e8532eaff0" }],
    ])("sends no approval when the %s differs from what was shown", async (_case, next) => {
      const app = await held(pending);
      const read = await app.read();
      if (read.status !== "pending") throw new Error("The review was not readable");
      app.serve(next);
      expect(await app.approve(read.content)).toBe("changed");
      expect(app.posts()).toBe(0);
      app.serve(pending);
      expect(await app.approve(read.content)).toBe("approved");
      expect(app.posts()).toBe(1);
    });
  });

  it("refuses a different configured app even on the same origin", async () => {
    const { entries, decideWorkspaceAppApproval } = await setup();
    const calendar = entries.find((entry) => entry.appId === "calendar")!;
    const request = vi.fn();
    vi.stubGlobal("document", { querySelectorAll: request });
    await expect(
      decideWorkspaceAppApproval(
        `${calendar.url}/mcp/approvals/0c8e018d-7c52-41f4-8ae9-79e8532eaff0`,
        "approve",
        undefined,
        "tasks",
      ),
    ).rejects.toThrow("Refused");
    expect(request).not.toHaveBeenCalled();
  });

  it.each(["used", "approved", "denied"])(
    "does not turn stale %s into a continuation",
    async (state) => {
      const { entries, decideWorkspaceAppApproval } = await setup();
      const appUrl = entries[0]!.url.replace(/\/$/, "");
      const request = vi.fn(async () => ({ ok: true, json: async () => ({ state }) }));
      vi.stubGlobal("document", {
        querySelectorAll: () => [
          {
            getURL: () => appUrl,
            executeJavaScript: (script: string) =>
              new Function("fetch", "location", `return ${script}`)(request, {
                origin: new URL(appUrl).origin,
              }),
          },
        ],
      });
      expect(
        await decideWorkspaceAppApproval(
          `${appUrl}/mcp/approvals/0c8e018d-7c52-41f4-8ae9-79e8532eaff0`,
          "deny",
          undefined,
          entries[0]!.appId,
        ),
      ).toBe("already_decided");
      expect(request).toHaveBeenCalledTimes(1);
    },
  );

  it.each(["approve", "deny"] as const)(
    "reports only this pending request's %s transition",
    async (decision) => {
      const { entries, decideWorkspaceAppApproval } = await setup();
      const appUrl = entries[0]!.url.replace(/\/$/, "");
      const request = vi.fn(async (_url: string, init: RequestInit) => ({
        ok: true,
        json: async () => ({
          state:
            init.method === "POST" ? (decision === "approve" ? "approved" : "denied") : "pending",
        }),
      }));
      vi.stubGlobal("document", {
        querySelectorAll: () => [
          {
            getURL: () => appUrl,
            executeJavaScript: (script: string) =>
              new Function("fetch", "location", `return ${script}`)(request, {
                origin: new URL(appUrl).origin,
              }),
          },
        ],
      });
      expect(
        await decideWorkspaceAppApproval(
          `${appUrl}/mcp/approvals/0c8e018d-7c52-41f4-8ae9-79e8532eaff0`,
          decision,
          undefined,
          entries[0]!.appId,
        ),
      ).toBe(decision === "approve" ? "approved" : "denied");
      expect(request).toHaveBeenCalledTimes(2);
    },
  );
});

it("uses only the requested app page in the destination environment, even when hidden", async () => {
  const { entries, decideWorkspaceAppApproval, useWorkspaceAppApprovalAvailable } = await setup();
  const tasks = entries.find((entry) => entry.appId === "tasks")!;
  const url = `${tasks.url}/mcp/approvals/0c8e018d-7c52-41f4-8ae9-79e8532eaff0`;
  const wrongEnvironment = vi.fn(async () => "approved");
  const wrongApp = vi.fn(async () => "approved");
  const signedOut = vi.fn(async () => "unavailable");
  const signedIn = vi.fn(async () => "approved");
  const guest = (page: string, environment: string, executeJavaScript: typeof signedIn) => ({
    getURL: () => page,
    dataset: {},
    executeJavaScript,
    closest: () => ({ dataset: { workspaceAppEnvironment: environment } }),
  });
  vi.stubGlobal("document", {
    querySelectorAll: () => [
      guest(tasks.url, "other", wrongEnvironment),
      guest(tasks.url.replace("tasks-2", "mail-2"), "env", wrongApp),
      guest(tasks.url, "env", signedOut),
      {
        ...guest(`${tasks.url}/my-issues`, "env", signedIn),
        closest: () => null,
        dataset: { previewTab: JSON.stringify(["env", "other-thread", "session", "tab"]) },
      },
    ],
  });
  const { EnvironmentId } = await import("@t3tools/contracts/baseSchemas");
  expect(
    await decideWorkspaceAppApproval(url, "approve", EnvironmentId.make("env"), tasks.appId),
  ).toBe("approved");
  expect(useWorkspaceAppApprovalAvailable(url, EnvironmentId.make("env"))).toBe(true);
  expect(useWorkspaceAppApprovalAvailable(url, EnvironmentId.make("absent"))).toBe(false);
  vi.stubGlobal("document", {
    querySelectorAll: () => [guest(tasks.url.replace("tasks-2", "mail-2"), "env", wrongApp)],
  });
  expect(useWorkspaceAppApprovalAvailable(url, EnvironmentId.make("env"))).toBe(false);
  expect(wrongEnvironment).not.toHaveBeenCalled();
  expect(wrongApp).not.toHaveBeenCalled();
  expect(signedOut).toHaveBeenCalledTimes(1);
  expect(signedIn).toHaveBeenCalledTimes(1);
});

it("hides an app without closing its guest, then supports full-page sidebar and docked agent opens", async () => {
  const close = vi.fn(async () => true);
  const app = await setup(undefined, undefined, { closeWorkspaceApp: close });
  const entry = app.entries[0]!;
  await app.openWorkspaceApp(entry, "panel");
  const cached = app.useWorkspaceAppCache();
  app.hideWorkspaceApp();
  expect(app.useWorkspaceApp()).toBeNull();
  expect(app.useWorkspaceAppCache()).toBe(cached);
  expect(close).not.toHaveBeenCalled();
  await app.openWorkspaceApp(entry, "fullPage");
  expect(app.useWorkspaceApp()).toEqual(entry);
  expect(app.currentWorkspaceAppMode()).toBe("fullPage");
  expect(await app.showWorkspaceAppBesideChat(entry)).toBe(false);
  expect(app.currentWorkspaceAppMode()).toBe("fullPage");
  app.hideWorkspaceApp();
  expect(await app.showWorkspaceAppBesideChat(entry)).toBe(true);
  expect(app.currentWorkspaceAppMode()).toBe("panel");
});

it.each([0, 1])(
  "settles a cold no-path pane with %i pending reads before judging rendering",
  async (pendingRequests) => {
    let resolveCapability!: () => void;
    let resolveWaiting!: () => void;
    const capability = new Promise<void>((resolve) => {
      resolveCapability = resolve;
    });
    const waiting = new Promise<void>((resolve) => {
      resolveWaiting = resolve;
    });
    vi.doMock("./workspaceAppUiCapability", async (importOriginal) => ({
      ...(await importOriginal<typeof import("./workspaceAppUiCapability")>()),
      workspaceAppCapabilitySettled: () => {
        resolveWaiting();
        return capability;
      },
    }));
    const app = await setup(undefined, undefined, { closeWorkspaceApp: async () => true });
    const entry = app.entries.find((entry) => entry.appId === "calendar")!;
    await app.openWorkspaceApp(entry, "panel");
    let settled = false;
    const executeJavaScript = vi.fn(async (script: string) => {
      if (script.includes("function waitForWorkspaceAppScreen")) {
        settled = true;
        return;
      }
      if (script.includes("function workspaceAppScreen"))
        return {
          url: entry.url,
          title: "Calendar",
          screen: "Calendar | Focus time 15:00-16:00".repeat(3),
          contentKey: settled ? "Focus time" : "",
          busy: false,
          pendingRequests,
          signIn: false,
          conversationUnavailable: false,
        };
      return {};
    });
    const guest = {
      executeJavaScript,
      getBoundingClientRect: () => ({ width: 800 }),
      closest: () => null,
      getURL: () => entry.url,
    };
    vi.stubGlobal("window", { ...window, setTimeout });
    vi.stubGlobal("document", {
      querySelectorAll: () => [
        { dataset: { workspaceApp: shellAppKey(entry) }, querySelector: () => guest },
      ],
      removeEventListener: vi.fn(),
    });
    const pending = app.readWorkspaceAppPane({ app: "calendar", baseUrl: entry.url });
    await waiting;
    expect(executeJavaScript).not.toHaveBeenCalled();
    resolveCapability();
    const result = await pending;
    expect(settled).toBe(true);
    expect(result).toMatchObject({ app: "calendar", title: "Calendar" });
    expect(result).not.toHaveProperty("status", "error");
  },
);

it.each([
  ["Calendar | Focus time 15:00-16:00".repeat(3), false, false, undefined, undefined, false],
  [
    "Mail is paused. Gmail requests resume when the account limit clears.",
    true,
    false,
    undefined,
    undefined,
    false,
  ],
  ["Inbox couldn’t be loaded. gmail_rate_limited", true, false, undefined, undefined, false],
  ["Decks Home Create Recent decks", false, false, undefined, undefined, false],
  ["Read thread", false, false, "false", undefined, false],
  ["Unread thread", false, false, "true", undefined, false],
  ["Loading…", true, true, undefined, undefined, false],
  ["Checking Gmail connection", false, true, undefined, undefined, false],
  ["Loading events…", false, true, undefined, undefined, false],
  // A day grid whose event rows are still skeleton blocks.
  ["Wed 18 All-day 1 AM 2 3 4 skeleton", false, true, undefined, undefined, false],
  [
    "November 2026. 8 AM 9 AM 10 AM 11 AM 12 PM",
    false,
    true,
    undefined,
    undefined,
    false,
    false,
    "Loading events",
  ],
  ["Inbox", true, true, undefined, undefined, false],
  ["No conversations", true, false, undefined, undefined, false],
  [
    "Event with a long opaque ID, 3 PM",
    false,
    false,
    undefined,
    "gcal_event_" + "x".repeat(8000),
    false,
  ],
  ["Selected event, 3 PM", false, false, undefined, "gcal_event_selected", true],
  ["Welcome. Sign in with Google", false, false, undefined, undefined, false, true],
])(
  "reads visible content readiness: %s",
  async (text, inbox, busy, unread, eventId, selected, auth = false, ariaLabel?: string) => {
    const { workspaceAppScreen } = await import("./workspaceAppScreen");
    class Element {
      tagName = "BODY";
      innerText = text;
      childNodes = [{ nodeType: 3, textContent: this.innerText }];
      closest(selector: string) {
        return selector === "[data-day]" && eventId ? { getAttribute: () => "2026-11-14" } : null;
      }
      getAttribute(name: string) {
        if (name === "aria-label") return ariaLabel ?? null;
        if (name === "data-mail-thread-id" && unread !== undefined) return "test-thread";
        if (name === "data-unread") return unread ?? null;
        if (name === "data-event-id") return eventId ?? null;
        return null;
      }
      hasAttribute(name: string) {
        return name === "data-event-id" && eventId !== undefined;
      }
      matches() {
        return selected;
      }
      getBoundingClientRect() {
        return {
          width: 800,
          height: text.startsWith("Decks") ? 0 : 600,
          top: 0,
          left: 0,
          bottom: 600,
          right: 800,
        };
      }
    }
    vi.stubGlobal("Element", Element);
    for (const name of ["HTMLAnchorElement", "HTMLInputElement", "HTMLTextAreaElement"])
      vi.stubGlobal(name, function StubElement() {});
    vi.stubGlobal(
      "Node",
      Object.assign(function StubNode() {}, { TEXT_NODE: 3 }),
    );
    vi.stubGlobal("getComputedStyle", () => ({
      display: "block",
      visibility: "visible",
      opacity: "1",
    }));
    vi.stubGlobal("innerHeight", 600);
    vi.stubGlobal("innerWidth", 800);
    vi.stubGlobal("location", { href: "https://example.invalid/calendar" });
    vi.stubGlobal("window", { __agentNativePaneRequests: { pending: 1 } });
    vi.stubGlobal("document", {
      body: new Element(),
      title: "Calendar",
      querySelectorAll: (selector: string) =>
        text.endsWith("skeleton") && selector.includes("skeleton") ? [new Element()] : [],
      querySelector: (selector: string) =>
        (selector === "[data-inbox-shell]" && inbox) ||
        (selector === "#agent-native-auth-root" && auth)
          ? new Element()
          : null,
    });
    const screen = workspaceAppScreen("https://example.invalid/calendar", 8000);
    expect(screen.busy).toBe(busy);
    expect(screen.signIn).toBe(auth);
    expect(screen.contentKey).toContain(text);
    if (unread !== undefined) expect(screen.screen).toContain(`data-unread=${unread}`);
    if (eventId) {
      expect(screen.screen).toContain("2026-11-14");
      expect(screen.truncated).toBe(false);
      expect(screen.screen.includes(`data-event-id=${eventId}`)).toBe(selected);
    }
  },
);

it("keeps same-view opens idle, refines in place, and fences a superseded navigation", async () => {
  const app = await setup(undefined, undefined, { closeWorkspaceApp: async () => true });
  const entry = app.entries.find((candidate) => candidate.appId === "mail")!;
  let url = `${entry.url}/home?folder=drafts&account=steve%40example.com`;
  let finishNavigation!: () => void;
  let startNavigation!: () => void;
  const navigationStarted = new Promise<void>((resolve) => {
    startNavigation = resolve;
  });
  const navigationFinished = new Promise<void>((resolve) => {
    finishNavigation = resolve;
  });
  const executeJavaScript = vi.fn(async (_script: string) => {
    startNavigation();
    await navigationFinished;
  });
  const loadURL = vi.fn(async () => undefined);
  const guest = { getURL: () => url, executeJavaScript, loadURL };
  vi.stubGlobal("document", {
    querySelectorAll: () => [
      { dataset: { workspaceApp: shellAppKey(entry) }, querySelector: () => guest },
    ],
  });
  expect(await app.showWorkspaceAppBesideChat(entry, `${entry.url}/home?folder=drafts`)).toBe(true);
  expect(executeJavaScript).not.toHaveBeenCalled();
  expect(await app.showWorkspaceAppBesideChat(entry)).toBe(true);
  expect(executeJavaScript).not.toHaveBeenCalled();
  const navigating = app.showWorkspaceAppBesideChat(entry, `${entry.url}/home`);
  await navigationStarted;
  expect(app.useWorkspaceAppNavigating(entry)).toBe(true);
  finishNavigation();
  expect(await navigating).toBe(true);
  expect(app.useWorkspaceAppNavigating(entry)).toBe(false);
  expect(executeJavaScript).toHaveBeenCalledTimes(1);
  expect(executeJavaScript.mock.calls[0]?.[0]).toContain("account=steve%40example.com");
  expect(loadURL).not.toHaveBeenCalled();
  url = "https://accounts.google.com/signin";
  await app.showWorkspaceAppBesideChat(entry, `${entry.url}/home`);
  expect(executeJavaScript).toHaveBeenCalledTimes(1);
  expect(await app.showWorkspaceAppBesideChat(entry, entry.url.replace("mail-2", "tasks-2"))).toBe(
    false,
  );
  const first = app.showWorkspaceAppBesideChat(entry, `${entry.url}/home?folder=drafts`);
  const second = app.showWorkspaceAppBesideChat(entry);
  expect(await first).toBe(false);
  expect(await second).toBe(true);
  expect(executeJavaScript).toHaveBeenCalledTimes(1);
});

describe("links clicked in chat", () => {
  const mountGuest = (entry: { workspaceId: string; appId: string }, url: string) => {
    const executeJavaScript = vi.fn(async (_script: string) => "ack");
    const loadURL = vi.fn(async () => undefined);
    const guest = { getURL: () => url, executeJavaScript, loadURL };
    vi.stubGlobal("document", {
      querySelectorAll: () => [
        { dataset: { workspaceApp: shellAppKey(entry) }, querySelector: () => guest },
      ],
    });
    return { executeJavaScript, loadURL };
  };

  it.each(["cold", "cached"] as const)(
    "opens %s Dispatch on signup return and keeps a custom workspace and layout on reload",
    async (guest) => {
      const app = await setup(undefined, undefined, { closeWorkspaceApp: async () => true });
      const { connectWorkspace } = await import("./connectedWorkspaces");
      const { workspaceAppLinkEntries } = await import("./useWorkspaceAppEntries");
      const origin = "https://workspace.example";
      const workspaceId = connectedWorkspaceId(origin);
      connectWorkspace({
        origin,
        workspaceId,
        displayName: "Example",
        apps: [
          {
            appId: "mail",
            displayName: "Mail",
            origin,
            startPath: "/mail",
            source: "workspace-app",
            capabilities: ["preview"],
          },
        ],
      });
      const dispatch = workspaceAppLinkEntries().find((entry) => entry.appId === "dispatch")!;
      const custom = workspaceAppLinkEntries().find((entry) => entry.workspaceId === workspaceId)!;
      if (guest === "cached") await app.openWorkspaceApp(dispatch);
      await app.openWorkspaceApp(custom, "fullPage");
      const resume = "https://labs.agent-native.com/dispatch/connect-agent?step=resume";
      expect(app.openWorkspaceAppLink(resume)).toBe(true);
      // A cold guest commits after makeRoom resolves with space in the cache.
      await Promise.resolve();
      expect(app.selectedWorkspaceAppKey()).toBe(shellAppKey(dispatch));
      expect(app.currentWorkspaceAppMode()).toBe("panel");
      expect(app.openWorkspaceAppLink(resume)).toBe(true);
      expect(app.selection()).toBe(shellAppKey(custom));
      vi.resetModules();
      const reloaded = await import("./WorkspaceApps");
      expect([reloaded.selectedWorkspaceAppKey(), reloaded.currentWorkspaceAppMode()]).toEqual([
        shellAppKey(custom),
        "fullPage",
      ]);
    },
  );

  it.each([
    ["account", "account=a", "account=b"],
    ["cv", "cv=1", "cv=2"],
    ["thread", "thread=1", "thread=2"],
    ["selected", "", "selected=1"],
    ["date", "date=2026-12-07", "date=2026-12-08"],
  ])("moves an open app to another %s without reloading it", async (_key, from, to) => {
    const app = await setup(undefined, undefined, { closeWorkspaceApp: async () => true });
    const entry = app.entries.find((candidate) => candidate.appId === "mail")!;
    const guest = mountGuest(entry, `${entry.url}/home?${from}`);
    expect(app.openWorkspaceAppLink(`${entry.url}/home?${to}`)).toBe(true);
    await vi.waitFor(() => expect(guest.executeJavaScript).toHaveBeenCalledOnce());
    const script = guest.executeJavaScript.mock.calls[0]![0];
    expect(script).toContain("history.pushState");
    expect(script).toContain(to);
    expect(guest.loadURL).not.toHaveBeenCalled();
    expect(app.selectedWorkspaceAppKey()).toBe(shellAppKey(entry));
    expect(app.selection()).toBe(shellAppKey(entry));
  });

  it("loads an open link that only the app's server can resolve", async () => {
    const app = await setup(undefined, undefined, { closeWorkspaceApp: async () => true });
    const entry = app.entries.find((candidate) => candidate.appId === "mail")!;
    const guest = mountGuest(entry, `${entry.url}/home`);
    const link = `${entry.url}/_agent-native/open?view=inbox&threadId=1`;
    expect(app.openWorkspaceAppLink(link)).toBe(true);
    await vi.waitFor(() => expect(guest.loadURL).toHaveBeenCalledWith(link));
    expect(guest.executeJavaScript).not.toHaveBeenCalled();
  });

  it("leaves other links, and every link without a desktop pane, to the browser", async () => {
    const desktop = await setup(undefined, undefined, { closeWorkspaceApp: async () => true });
    expect(desktop.openWorkspaceAppLink("https://example.com/mail-2/home")).toBe(false);
    expect(desktop.selectedWorkspaceAppKey()).toBeNull();
    const browser = await setup();
    const entry = browser.entries.find((candidate) => candidate.appId === "mail")!;
    expect(browser.openWorkspaceAppLink(`${entry.url}/home`)).toBe(false);
  });
});

it("routes only available apps in the pane's environment and preserves full-window layouts", async () => {
  const app = await setup(undefined, undefined, { closeWorkspaceApp: async () => true });
  const { EnvironmentId } = await import("@t3tools/contracts/baseSchemas");
  const environmentId = EnvironmentId.make("intent-environment");
  const otherEnvironment = EnvironmentId.make("other-environment");
  app.setWorkspaceAppEnvironment(environmentId);
  vi.stubGlobal("document", { querySelectorAll: () => [] });
  expect(app.routeWorkspaceAppIntent("show my tasks", otherEnvironment)).toBeNull();
  expect(app.useWorkspaceApp()).toBeNull();
  const view = app.routeWorkspaceAppIntent("show my tasks", environmentId);
  expect(view?.url).toBe("https://labs.agent-native.com/tasks-2/my-issues");
  await Promise.resolve();
  expect(app.useWorkspaceApp()?.appId).toBe("tasks");
  expect(app.routeWorkspaceAppIntent("tell me a joke", environmentId)).toBeNull();
  expect(app.useWorkspaceApp()?.appId).toBe("tasks");
  app.setWorkspaceAppMode("fullPage");
  expect(app.routeWorkspaceAppIntent("show my calendar", environmentId)).toBeNull();
  expect(app.useWorkspaceApp()?.appId).toBe("tasks");
  vi.stubGlobal("desktopBridge", undefined);
  expect(app.routeWorkspaceAppIntent("show my tasks", environmentId)).toBeNull();
  vi.doMock("./useWorkspaceAppEntries", () => ({
    workspaceAppEntries: () => [],
    workspaceAppLinkEntries: () => [],
    subscribeWorkspaceApps: () => () => {},
  }));
  const unavailable = await setup(undefined, undefined, { closeWorkspaceApp: async () => true });
  unavailable.setWorkspaceAppEnvironment(environmentId);
  expect(unavailable.routeWorkspaceAppIntent("show my tasks", environmentId)).toBeNull();
  expect(unavailable.useWorkspaceApp()).toBeNull();
});

it("starts routing without waiting and only opens the pane for a current, explicit choice", async () => {
  const app = await setup(undefined, undefined, { closeWorkspaceApp: async () => true });
  const { EnvironmentId } = await import("@t3tools/contracts/baseSchemas");
  const environmentId = EnvironmentId.make("route-environment");
  app.setWorkspaceAppEnvironment(environmentId);
  vi.stubGlobal("document", { querySelectorAll: () => [] });
  let answer!: (result: AppIntentRouteResult) => void;
  const call = vi.fn(
    () =>
      new Promise<AppIntentRouteResult>((resolve) => {
        answer = resolve;
      }),
  );
  const routing = app.beginWorkspaceAppRouting("open Mail", environmentId, {
    call,
  });
  expect(call).toHaveBeenCalledTimes(1);
  expect(routing?.view).toBeNull();
  expect(app.useWorkspaceApp()).toBeNull();
  answer({ status: "ok", app: "mail", paneChoice: true });
  expect((await routing!.settled).disposition).toEqual({ kind: "opened", app: "mail" });
  await vi.waitFor(() => expect(app.useWorkspaceApp()?.appId).toBe("mail"));

  const proposal = app.beginWorkspaceAppRouting("did Dana get back to me", environmentId, { call });
  answer({ status: "ok", app: "tasks" });
  expect((await proposal!.settled).disposition).toEqual({ kind: "kept", app: "mail" });
  expect(app.useWorkspaceApp()?.appId).toBe("mail");

  // A tool commit invalidates a pending route before its response can change the pane.
  const second = app.beginWorkspaceAppRouting("show my tasks", environmentId, { call });
  expect(second?.view).toBeNull();
  expect(app.useWorkspaceApp()?.appId).toBe("mail");
  app.cancelWorkspaceAppRouting();
  answer({ status: "ok", app: "tasks", paneChoice: true });
  expect((await second!.settled).disposition).toEqual({ kind: "skipped", reason: "stale" });
  expect(app.useWorkspaceApp()?.appId).toBe("mail");

  // not_configured and none leave the pane alone.
  const third = app.beginWorkspaceAppRouting("tell me a joke", environmentId, { call });
  answer({ status: "ok", app: "none" });
  expect((await third!.settled).disposition.kind).toBe("chat_only");
  expect(app.useWorkspaceApp()?.appId).toBe("mail");
});

it("cancels a committed route that is still waiting to switch panes", async () => {
  let finishClose!: (allowed: boolean) => void;
  const app = await setup(undefined, undefined, {
    closeWorkspaceApps: () =>
      new Promise<boolean>((resolve) => {
        finishClose = resolve;
      }),
  });
  const { EnvironmentId } = await import("@t3tools/contracts/baseSchemas");
  const environmentId = EnvironmentId.make("delayed-commit");
  app.setWorkspaceAppEnvironment(environmentId);
  vi.stubGlobal("document", { querySelectorAll: () => [] });
  await app.openWorkspaceApp(app.entries[0]!, "panel");
  const original = app.useWorkspaceApp()?.appId;

  const route = app.beginWorkspaceAppRouting("open Calendar", environmentId, {
    call: async () => ({ status: "ok", app: "calendar", paneChoice: true }),
  });
  await vi.waitFor(() => expect(finishClose).toBeTypeOf("function"));
  app.cancelWorkspaceAppRouting();
  finishClose(true);
  expect((await route!.settled).disposition).toEqual({ kind: "skipped", reason: "open_failed" });
  expect(app.useWorkspaceApp()?.appId).toBe(original);
});

it("retires the keyword pre-open when its flag is off", async () => {
  const app = await setup(undefined, undefined, { closeWorkspaceApp: async () => true });
  const { EnvironmentId } = await import("@t3tools/contracts/baseSchemas");
  const environmentId = EnvironmentId.make("flag-environment");
  app.setWorkspaceAppEnvironment(environmentId);
  vi.stubGlobal("document", { querySelectorAll: () => [] });
  vi.stubGlobal("localStorage", { getItem: () => "off" });
  expect(app.keywordPreOpenEnabled()).toBe(false);
  expect(app.routeWorkspaceAppIntent("show my tasks", environmentId)).toBeNull();
  vi.stubGlobal("localStorage", { getItem: () => null });
  expect(app.keywordPreOpenEnabled()).toBe(true);
});

it("opens Dispatch /apps on cold start, over an open pane, and when keyword pre-open is off", async () => {
  const app = await setup(undefined, undefined, { closeWorkspaceApp: async () => true });
  const { EnvironmentId } = await import("@t3tools/contracts/baseSchemas");
  const environmentId = EnvironmentId.make("dispatch-apps-env");
  app.setWorkspaceAppEnvironment(environmentId);
  vi.stubGlobal("document", { querySelectorAll: () => [] });

  const { workspaceAppEntries, workspaceAppLinkEntries } = await import("./useWorkspaceAppEntries");
  const dispatchEntry = workspaceAppLinkEntries().find(
    (candidate) => candidate.appId === "dispatch",
  )!;
  const designEntry = workspaceAppEntries().find((candidate) => candidate.appId === "design")!;
  expect(dispatchEntry).toBeDefined();
  expect(app.coldStartUrl(dispatchEntry)).toBe("https://labs.agent-native.com/dispatch/apps");

  // Even while Design is open, every apps-list phrasing switches to Dispatch /apps immediately.
  for (const prompt of ["what apps do I have", "list the apps in this workspace", "show my apps"]) {
    await app.showWorkspaceAppBesideChat(designEntry);
    expect(app.useWorkspaceApp()?.appId).toBe("design");
    const view = app.routeWorkspaceAppIntent(prompt, environmentId);
    expect(view?.appId).toBe("dispatch");
    expect(view?.url).toBe("https://labs.agent-native.com/dispatch/apps");
    await vi.waitFor(() => expect(app.useWorkspaceApp()?.appId).toBe("dispatch"));
  }

  // When keyword pre-open is off and Dispatch is currently on /dispatch/chat, beginWorkspaceAppRouting still navigates the guest to /dispatch/apps.
  const executeJavaScript = vi.fn(async (_script: string) => undefined);
  const dispatchGuest = {
    getURL: () => "https://labs.agent-native.com/dispatch/chat",
    executeJavaScript,
  };
  vi.stubGlobal("document", {
    querySelectorAll: () => [
      {
        dataset: {
          workspaceApp: shellAppKey(dispatchEntry),
          workspaceAppEnvironment: environmentId,
        },
        querySelector: () => dispatchGuest,
      },
    ],
  });
  await app.showWorkspaceAppBesideChat(designEntry);
  vi.stubGlobal("localStorage", { getItem: () => "off" });
  const routing = app.beginWorkspaceAppRouting("show my apps", environmentId, {
    call: async () => ({ status: "ok", app: "dispatch", paneChoice: true }),
  });
  expect(routing?.view).toBeNull();
  expect((await routing!.settled).disposition).toEqual({
    kind: "switched",
    from: "design",
    to: "dispatch",
  });
  await vi.waitFor(() => {
    expect(app.useWorkspaceApp()?.appId).toBe("dispatch");
    expect(executeJavaScript).toHaveBeenCalled();
    expect(executeJavaScript.mock.calls.some(([script]) => script.includes("/dispatch/apps"))).toBe(
      true,
    );
  });
  vi.stubGlobal("localStorage", { getItem: () => null });
});

it("delivers a view requested while the retained guest is still attaching", async () => {
  const app = await setup(undefined, undefined, { closeWorkspaceApp: async () => true });
  const entry = app.entries.find((candidate) => candidate.appId === "mail")!;
  let url = "about:blank";
  let ready: (() => void) | undefined;
  let navigated!: () => void;
  const navigation = new Promise<void>((resolve) => {
    navigated = resolve;
  });
  const executeJavaScript = vi.fn(async (_script: string) => {
    navigated();
  });
  const guest = {
    getURL: () => url,
    executeJavaScript,
    addEventListener: (_name: string, listener: () => void) => {
      ready = listener;
    },
  };
  vi.stubGlobal("document", {
    querySelectorAll: () => [
      { dataset: { workspaceApp: shellAppKey(entry) }, querySelector: () => guest },
    ],
  });
  expect(await app.showWorkspaceAppBesideChat(entry, `${entry.url}/home?folder=drafts`)).toBe(true);
  expect(executeJavaScript).not.toHaveBeenCalled();
  url = `${entry.url}/home`;
  ready?.();
  await navigation;
  expect(executeJavaScript.mock.calls[0]?.[0]).toContain("folder=drafts");
});

it("ignores a retained pane from another desktop connection", async () => {
  const app = await setup(undefined, undefined, { closeWorkspaceApp: async () => false });
  const { EnvironmentId } = await import("@t3tools/contracts/baseSchemas");
  const entry = app.entries.find((item) => item.appId === "tasks")!;
  const first = EnvironmentId.make("first");
  app.setWorkspaceAppEnvironment(first);
  await app.openWorkspaceApp(entry);
  app.registerWorkspaceAppGuest(entry, 7);
  const guest = { getURL: () => entry.url, executeJavaScript: vi.fn(async () => ["Tasks"]) };
  vi.stubGlobal("document", {
    querySelectorAll: () => [
      {
        dataset: { workspaceApp: shellAppKey(entry), workspaceAppEnvironment: first },
        querySelector: () => guest,
      },
    ],
  });
  expect(await app.readDispatchCatalog(entry)).toEqual(["Tasks"]);
  app.setWorkspaceAppEnvironment(EnvironmentId.make("second"));
  expect(await app.readDispatchCatalog(entry)).toBeNull();
  expect(guest.executeJavaScript).toHaveBeenCalledTimes(1);
  app.setWorkspaceAppEnvironment(first);
  expect(await app.readDispatchCatalog(entry)).toEqual(["Tasks"]);
});

it("uses only the requested desktop connection for automatic app setup", async () => {
  const app = await setup(undefined, undefined, { closeWorkspaceApp: async () => true });
  const { EnvironmentId } = await import("@t3tools/contracts/baseSchemas");
  const entry = app.entries.find((item) => item.appId === "tasks")!;
  const sibling = app.entries.find((item) => item.appId === "calendar")!;
  const environment = EnvironmentId.make("current");
  app.setWorkspaceAppEnvironment(environment);
  const previous = { getURL: () => entry.url, executeJavaScript: vi.fn(async () => false) };
  const other = { getURL: () => sibling.url, executeJavaScript: vi.fn(async () => false) };
  const pane = (item: ShellAppEntry, owner: string, guest: typeof previous) => ({
    dataset: { workspaceApp: shellAppKey(item), workspaceAppEnvironment: owner },
    querySelector: () => guest,
  });
  vi.stubGlobal("document", {
    querySelectorAll: (selector: string) =>
      selector === "webview"
        ? [previous, other]
        : [pane(entry, "old", previous), pane(sibling, environment, other)],
  });
  const request = new URL(entry.url + "/mcp/connect");
  request.searchParams.set("user_code", "fixture");
  await app.authorizeWorkspaceAppDevice(entry, request.href);
  expect(previous.executeJavaScript).not.toHaveBeenCalled();
  expect(other.executeJavaScript).toHaveBeenCalledTimes(1);
});

it.each(["pane", "account"])("drops a late Calendar identity after a %s switch", async (change) => {
  const app = await setup(undefined, undefined, { closeWorkspaceApp: async () => true });
  const entry = app.entries.find((item) => item.appId === "calendar")!;
  let begin!: () => void;
  const started = new Promise<void>((resolve) => {
    begin = resolve;
  });
  let finish!: (context: { calendarId: string }) => void;
  const reply = new Promise<{ calendarId: string }>((resolve) => {
    finish = resolve;
  });
  let url = entry.url + "?account=alpha";
  let guest = {
    getURL: () => url,
    executeJavaScript: () => {
      begin();
      return reply;
    },
  };
  vi.stubGlobal("window", { ...window, setTimeout });
  vi.stubGlobal("document", {
    querySelectorAll: () => [
      { dataset: { workspaceApp: shellAppKey(entry) }, querySelector: () => guest },
    ],
    removeEventListener: vi.fn(),
  });
  const read = () =>
    app.readWorkspaceAppPane({ app: "calendar", baseUrl: entry.url, operation: "readContext" });
  const previous = read();
  await started;
  const replacement = {
    getURL: () => url,
    executeJavaScript: async () => ({ calendarId: "current" }),
  };
  if (change === "pane") guest = replacement;
  else url = entry.url + "?account=beta";
  finish({ calendarId: "old" });
  expect(await previous).toMatchObject({ code: "pane_not_available" });
  guest = replacement;
  expect(await read()).toMatchObject({ context: { calendarId: "current" } });
});

it.each([false, true])(
  "reads a Calendar identity without changing pane selection (visible: %s)",
  async (visible) => {
    const app = await setup(undefined, undefined, { closeWorkspaceApp: async () => true });
    const entry = app.entries.find((entry) => entry.appId === "calendar")!;
    if (visible) await app.openWorkspaceApp(entry, "fullPage");
    const context = { calendarId: "own-calendar", accountEmail: "user@example.com" };
    const guest = {
      getURL: () => entry.url,
      executeJavaScript: vi.fn(async () => context),
      getBoundingClientRect: () => ({ width: visible ? 800 : 0 }),
      closest: () => (visible ? null : {}),
    };
    vi.stubGlobal("window", { ...window, setTimeout });
    vi.stubGlobal("document", {
      querySelectorAll: () => [
        { dataset: { workspaceApp: shellAppKey(entry) }, querySelector: () => guest },
      ],
      removeEventListener: vi.fn(),
    });
    const selection = app.useWorkspaceApp();
    expect(
      await app.readWorkspaceAppPane({
        app: "calendar",
        baseUrl: entry.url,
        operation: "readContext",
      }),
    ).toMatchObject({ context });
    expect(app.useWorkspaceApp()).toBe(selection);
    expect(guest.executeJavaScript).toHaveBeenCalledTimes(1);
  },
);

it.each([
  [undefined, undefined],
  ["/day/2026/11/16", undefined],
  ["/day/2026/11/16?account=beta", undefined],
  ["/day/2026/11/16?account=beta", undefined, "/week/2026/11/15"],
  ["/day/2026/11/16?account=beta", undefined, "/day/2026/11/15", "redirect"],
  [undefined, "/day/2026/11/15?account=user%40example.com"],
])(
  "refreshes the Calendar in place after a write even in full-page mode (day: %s)",
  async (refreshPath, path, view = "/day/2026/11/15", redirect = "") => {
    const app = await setup(undefined, undefined, { closeWorkspaceApp: async () => true });
    const entry = app.entries.find((entry) => entry.appId === "calendar")!;
    await app.openWorkspaceApp(entry, "fullPage");
    const current = `${entry.url}${view}?account=user%40example.com`;
    const guest = {
      getURL: () => current,
      loadURL: vi.fn(async () => {}),
      executeJavaScript: vi.fn(async (_script: string) => ({
        app: "calendar",
        url: !redirect && refreshPath?.includes("account=") ? entry.url + refreshPath : current,
        screen: "Fresh Calendar",
      })),
    };
    vi.stubGlobal("document", {
      querySelectorAll: () => [
        { dataset: { workspaceApp: shellAppKey(entry) }, querySelector: () => guest },
      ],
    });
    expect(
      await app.readWorkspaceAppPane({
        app: "calendar",
        baseUrl: entry.url,
        toolDone: "manage-event",
        ...(path ? { path } : {}),
        refreshPath,
      }),
    ).toMatchObject(redirect ? { code: "navigation_failed" } : { screen: "Fresh Calendar" });
    expect(guest.loadURL).not.toHaveBeenCalled();
    const script = guest.executeJavaScript.mock.calls.at(-1)?.[0] ?? "";
    expect(script).toContain('"agent-native:tool-done"');
    expect(script.includes("history.pushState")).toBe(refreshPath !== undefined);
    if (refreshPath) {
      const destination = refreshPath.includes("?")
        ? refreshPath
        : refreshPath + "?account=user%40example.com";
      expect(script).toContain(JSON.stringify(entry.url + destination));
    }
    expect(app.currentWorkspaceAppMode()).toBe("fullPage");
  },
);

it.each([undefined, "/drafts"])(
  "a read elsewhere leaves the app already showing that route alone (path: %s)",
  async (path) => {
    const app = await setup(undefined, undefined, { closeWorkspaceApp: async () => true });
    const entry = app.entries.find((entry) => entry.appId === "mail")!;
    await app.openWorkspaceApp(entry, "panel");
    const guest = { getURL: () => `${entry.url}/drafts`, executeJavaScript: vi.fn() };
    vi.stubGlobal("document", {
      querySelectorAll: () => [
        { dataset: { workspaceApp: shellAppKey(entry) }, querySelector: () => guest },
      ],
    });
    expect(
      await app.readWorkspaceAppPane({
        app: "mail",
        baseUrl: entry.url,
        follow: true,
        show: true,
        ...(path === undefined ? {} : { path }),
      }),
    ).toMatchObject({ unchanged: true, url: `${entry.url}/drafts` });
    expect(guest.executeJavaScript).not.toHaveBeenCalled();
  },
);

it("uses only the selected guest's child tab and discards a claim superseded by a pane switch", async () => {
  const app = await setup(undefined, undefined, { closeWorkspaceApp: async () => true });
  const mail = app.entries.find((entry) => entry.appId === "mail")!;
  const calendar = app.entries.find((entry) => entry.appId === "calendar")!;
  await app.openWorkspaceApp(mail, "panel");
  let resolveMailClaim!: (claim: { tabId: string }) => void;
  const claimMail = vi.fn(
    (_script: string) =>
      new Promise<{ tabId: string }>((resolve) => {
        resolveMailClaim = resolve;
      }),
  );
  const claimCalendar = vi.fn(async (_script: string) => ({ tabId: "calendar-child" }));
  const mailGuest = { executeJavaScript: claimMail };
  const calendarGuest = { executeJavaScript: claimCalendar };
  vi.stubGlobal("document", {
    querySelectorAll: () => [
      { dataset: { workspaceApp: shellAppKey(mail) }, querySelector: () => mailGuest },
      { dataset: { workspaceApp: shellAppKey(calendar) }, querySelector: () => calendarGuest },
    ],
  });

  await expect(
    app.claimWorkspaceAppPaneTab({ app: "calendar", baseUrl: calendar.url }),
  ).resolves.toEqual({ code: "pane_not_available" });
  expect(claimCalendar).not.toHaveBeenCalled();
  const pending = app.claimWorkspaceAppPaneTab({ app: "mail", baseUrl: mail.url });
  expect(claimMail.mock.calls[0]?.[0]).toContain(
    "/_agent-native/application-state/browser-tab-used",
  );
  await app.openWorkspaceApp(calendar, "panel");
  resolveMailClaim({ tabId: "mail-child" });
  await expect(pending).resolves.toEqual({ code: "pane_not_available" });
  await expect(
    app.claimWorkspaceAppPaneTab({ app: "calendar", baseUrl: calendar.url }),
  ).resolves.toEqual({ tabId: "calendar-child" });
});

it("brings a written app forward instead of refreshing it unseen", async () => {
  const app = await setup(undefined, undefined, { closeWorkspaceApp: async () => true });
  const mail = app.entries.find((entry) => entry.appId === "mail")!;
  const calendar = app.entries.find((entry) => entry.appId === "calendar")!;
  await app.openWorkspaceApp(mail, "panel");
  const url = `${calendar.url}/day/2026/11/16`;
  const guest = {
    getURL: () => url,
    getBoundingClientRect: () => ({ width: 800 }),
    closest: () => null,
    loadURL: vi.fn(async () => {}),
    executeJavaScript: vi.fn(async () => ({
      url,
      title: "Calendar",
      screen: "Monday, November 16 | Team sync 9:00 AM | Design review 11:00 AM | Lunch",
      contentKey: "day",
      busy: false,
      pendingRequests: 0,
    })),
  };
  vi.stubGlobal("window", { ...window, setTimeout, clearTimeout });
  vi.stubGlobal("document", {
    querySelectorAll: () => [
      { dataset: { workspaceApp: shellAppKey(calendar) }, querySelector: () => guest },
    ],
    removeEventListener: vi.fn(),
  });
  await app.readWorkspaceAppPane({
    app: "calendar",
    baseUrl: calendar.url,
    toolDone: "manage-event",
    refreshPath: "/day/2026/11/16",
  });
  expect(app.selectedWorkspaceAppKey()).toBe(shellAppKey(calendar));
});

it.each([
  [
    "rewrites the opened route's query",
    "/home?split=important&selected=kyle",
    "/home?split=important&selected=first",
  ],
  ["redirects a route it does not have", "/inbox", "/home?split=important"],
  ["switches accounts", "/thread/42?account=alpha", "/home?thread=42&account=beta", true],
  ["would redirect its bare root", "/", "/home?split=important&selected=old"],
])("handles router changes: %s", async (_name, path, routed, wrongAccount = false) => {
  const app = await setup(undefined, undefined, { closeWorkspaceApp: async () => true });
  const entry = app.entries.find((entry) => entry.appId === "mail")!;
  await app.openWorkspaceApp(entry, "panel");
  let url = `${entry.url}/home?split=important&selected=old`;
  const guest = {
    getURL: () => url,
    getBoundingClientRect: () => ({ width: 800 }),
    closest: () => null,
    loadURL: vi.fn(async () => {}),
    executeJavaScript: vi.fn(async (script: string) => {
      // Mail keeps its own highlighted row instead of the one the agent named.
      if (script.includes("history.pushState")) url = `${entry.url}${routed}`;
      return {
        url,
        title: "Inbox",
        screen: "Inbox | Kyle Fowler, Re: access key | Ketty, 30 day notice | Matt, Q2 update",
        contentKey: "inbox",
        busy: false,
        pendingRequests: 0,
      };
    }),
  };
  vi.stubGlobal("window", { ...window, setTimeout, clearTimeout });
  vi.stubGlobal("document", {
    querySelectorAll: () => [
      { dataset: { workspaceApp: shellAppKey(entry) }, querySelector: () => guest },
    ],
    removeEventListener: vi.fn(),
  });
  const result = await app.readWorkspaceAppPane({ app: "mail", baseUrl: entry.url, path });
  if (wrongAccount) {
    expect(result).toMatchObject({ status: "error", code: "navigation_failed" });
    expect(result).not.toHaveProperty("screen");
  } else {
    expect(result).toMatchObject({ app: "mail", title: "Inbox", url: `${entry.url}${routed}` });
  }
  expect(guest.loadURL).not.toHaveBeenCalled();
  expect(guest.executeJavaScript.mock.calls.some(([script]) => script.includes("pushState"))).toBe(
    true,
  );
});

describe("slow app pages", () => {
  const rows = "Inbox | Steve, Weekly sync, 9:00 AM | Billing, Invoice due, 8:15 AM | Docs, Review";
  const ok = { selected: true, locationMatches: true };

  it.each([
    ["content, idle", rows, false, ok, false, "ready"],
    ["empty shell before the budget", "", false, ok, false, "wait"],
    ["busy with rows before the budget", rows, true, ok, false, "wait"],
    ["other page before the budget", rows, false, { ...ok, locationMatches: false }, false, "wait"],
    ["busy with rows at the budget", rows, true, ok, true, "partial"],
    ["nothing rendered at the budget", "Loading", true, ok, true, "failed"],
    ["other page at the budget", rows, false, { ...ok, locationMatches: false }, true, "partial"],
    ["another app selected", rows, false, { ...ok, selected: false }, false, "failed"],
  ] as const)("judges a read: %s", (_name, screen, busy, state, expired, verdict) => {
    expect(judgeWorkspaceAppRead({ screen, busy }, { ...state, expired })).toBe(verdict);
  });

  it.each([
    ["idle page with the route up", "", false, ok, false, "ready"],
    ["busy page with the route up", "Loading", true, ok, false, "wait"],
    ["busy page at the budget", "Loading", true, ok, true, "partial"],
    ["other page before the budget", rows, false, { ...ok, locationMatches: false }, false, "wait"],
    ["other page at the budget", rows, false, { ...ok, locationMatches: false }, true, "partial"],
    ["another app selected", rows, false, { ...ok, selected: false }, false, "failed"],
  ] as const)("judges a show: %s", (_name, screen, busy, state, expired, verdict) => {
    expect(judgeWorkspaceAppRead({ screen, busy }, { ...state, expired, show: true })).toBe(
      verdict,
    );
  });

  async function slowMail(
    screenAt: (elapsedMs: number) => { screen: string; busy: boolean; writePending?: boolean },
  ) {
    vi.doMock("./workspaceAppUiCapability", async (importOriginal) => ({
      ...(await importOriginal<typeof import("./workspaceAppUiCapability")>()),
      workspaceAppCapabilitySettled: async () => {},
    }));
    const app = await setup(undefined, undefined, { closeWorkspaceApp: async () => true });
    const entry = app.entries.find((candidate) => candidate.appId === "mail")!;
    await app.openWorkspaceApp(entry, "panel");
    let elapsed = 0;
    vi.stubGlobal("performance", { now: () => elapsed });
    const guest = {
      getBoundingClientRect: () => ({ width: 800 }),
      closest: () => null,
      getURL: () => `${entry.url}/home`,
      executeJavaScript: vi.fn(async (script: string) => {
        if (script.includes("function waitForWorkspaceAppScreen")) {
          elapsed += 3000;
          return;
        }
        if (script.includes("function workspaceAppScreen"))
          return {
            url: `${entry.url}/home`,
            title: "Mail",
            ...screenAt(elapsed),
            contentKey: screenAt(elapsed).screen,
            pendingRequests: 0,
            signIn: false,
            conversationUnavailable: false,
          };
        return {};
      }),
    };
    vi.stubGlobal("window", { ...window, setTimeout });
    vi.stubGlobal("document", {
      querySelectorAll: () => [
        { dataset: { workspaceApp: shellAppKey(entry) }, querySelector: () => guest },
      ],
      removeEventListener: vi.fn(),
    });
    return { app, entry, guest, advance: (ms: number) => (elapsed += ms) };
  }

  it("waits out a slow page and returns its rows without a banner", async () => {
    const { app, entry } = await slowMail((elapsed) =>
      elapsed < 2000 ? { screen: "", busy: false } : { screen: rows, busy: false },
    );
    const result = await app.readWorkspaceAppPane({ app: "mail", baseUrl: entry.url });
    expect(result).toMatchObject({ screen: rows });
    expect(result).not.toHaveProperty("status", "error");
    expect(result).not.toHaveProperty("note");
    expect(app.useWorkspaceAppError()).toBeNull();
  });

  it("does not verify a custom version from a guest still showing production", async () => {
    const { app, entry } = await slowMail(() => ({ screen: rows, busy: false }));
    const { setWorkspaceAppUrlOverrides } = await import("./useWorkspaceAppEntries");
    setWorkspaceAppUrlOverrides(new Map([[entry.profileId, "http://127.0.0.1:4321/mail-2"]]));
    const result = await app.readWorkspaceAppPane({ app: "mail", baseUrl: entry.url });
    expect(result).toMatchObject({ status: "error", code: "navigation_failed" });
    expect(result).not.toHaveProperty("screen");
  });

  it("returns visible rows that are still busy as partial, not failed", async () => {
    const { app, entry } = await slowMail(() => ({ screen: rows, busy: true }));
    const result = await app.readWorkspaceAppPane({ app: "mail", baseUrl: entry.url });
    expect(result).toMatchObject({
      screen: rows,
      note: WORKSPACE_APP_PARTIAL_NOTE,
    });
    expect(app.useWorkspaceAppError()).toBeNull();
  });

  it.each([true, false])(
    "marks a snapshot that still predates its write at the cap (stale: %s)",
    async (stale) => {
      const { app, entry } = await slowMail((elapsed) => ({
        screen: rows,
        busy: false,
        writePending: stale || elapsed === 0,
      }));
      const result = await app.readWorkspaceAppPane({
        app: "mail",
        baseUrl: entry.url,
        expectedFields: { subject: "Weekly sync" },
      });
      expect(result).toMatchObject({ screen: rows });
      if (stale) expect(result).toHaveProperty("note", WORKSPACE_APP_STALE_WRITE_NOTE);
      else expect(result).not.toHaveProperty("note");
    },
  );

  it("bounds a read that never finishes to the read budget, and a show to the show budget", async () => {
    for (const [show, budget] of [
      [false, WORKSPACE_APP_LOAD_WAIT_MS],
      [true, WORKSPACE_APP_SHOW_SETTLE_MS],
    ] as const) {
      const { app, entry, guest } = await slowMail(() => ({ screen: rows, busy: true }));
      const settles: number[] = [];
      const run = guest.executeJavaScript.getMockImplementation()!;
      guest.executeJavaScript.mockImplementation(async (script: string) => {
        const timeout = script.match(/, (\d+), \d+, (?:true|false), \{ url:/)?.[1];
        if (script.includes("function waitForWorkspaceAppScreen") && timeout !== undefined)
          settles.push(Number(timeout));
        return run(script);
      });
      const result = await app.readWorkspaceAppPane({
        app: "mail",
        baseUrl: entry.url,
        ...(show ? { show: true } : {}),
      });
      expect(result).toMatchObject({ screen: rows });
      expect(settles.length).toBeGreaterThan(0);
      for (const timeout of settles) expect(timeout).toBeLessThanOrEqual(budget);
      expect(result).toHaveProperty("note", WORKSPACE_APP_PARTIAL_NOTE);
    }
  });

  it("fails a page that never renders, points Mail at its read tools, and clears the banner once rows render", async () => {
    let rendered = false;
    const { app, entry, guest } = await slowMail(() =>
      rendered ? { screen: rows, busy: false } : { screen: "", busy: false },
    );
    const result = await app.readWorkspaceAppPane({ app: "mail", baseUrl: entry.url });
    expect(result).toMatchObject({ status: "error", code: "navigation_failed" });
    expect((result as { message: string }).message).toContain("Pane not rendered yet");
    expect((result as { message: string }).message).toContain("list-mail-for-chat");
    expect(app.useWorkspaceAppError()).toContain("did not finish rendering");
    await app.clearWorkspaceAppPaneErrorIfRendered(guest, entry.url);
    expect(app.useWorkspaceAppError()).not.toBeNull();
    rendered = true;
    await app.clearWorkspaceAppPaneErrorIfRendered(guest, entry.url);
    expect(app.useWorkspaceAppError()).toBeNull();
  });
});

describe("urlOnDeployment", () => {
  const custom = "https://c-0123456789ab--agent-native-labs-workspace.netlify.app/tasks-2";
  it.each([
    [
      "moves a saved page onto the selected deployment",
      "https://labs.agent-native.com/tasks-2/my-issues?x=1#a",
      custom,
      `${custom}/my-issues?x=1#a`,
    ],
    [
      "moves a custom page back to prod",
      `${custom}/my-issues`,
      "https://labs.agent-native.com/tasks-2",
      "https://labs.agent-native.com/tasks-2/my-issues",
    ],
    ["keeps a page already on the deployment", `${custom}/inbox`, custom, `${custom}/inbox`],
    [
      "falls back to the app root outside the app's path",
      "https://labs.agent-native.com/mail-2/home",
      custom,
      custom,
    ],
    ["falls back when there is no saved page", undefined, custom, custom],
  ])("%s", (_name, saved, entryUrl, expected) => {
    expect(urlOnDeployment(saved, entryUrl)).toBe(expected);
  });
});

it("a current-screen read cancels a delayed reveal of an earlier Design object", async () => {
  let release!: () => void;
  let waiting!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const started = new Promise<void>((resolve) => {
    waiting = resolve;
  });
  let calls = 0;
  vi.doMock("./workspaceAppUiCapability", async (importOriginal) => ({
    ...(await importOriginal<typeof import("./workspaceAppUiCapability")>()),
    workspaceAppCapabilitySettled: () => {
      if (++calls !== 1) return Promise.resolve();
      waiting();
      return gate;
    },
  }));
  const app = await setup(undefined, undefined, { closeWorkspaceApp: async () => true });
  const entry = app.entries.find((candidate) => candidate.appId === "design")!;
  await app.openWorkspaceApp(entry, "panel");
  const url = `${entry.url}/home`;
  const guest = {
    getURL: () => url,
    getBoundingClientRect: () => ({ width: 800 }),
    closest: () => null,
    executeJavaScript: vi.fn(async (_script: string) => ({
      url,
      title: "Design",
      screen: "Recent checkout search: No designs match your search".repeat(2),
      contentKey: "checkout",
      busy: false,
      pendingRequests: 0,
    })),
  };
  vi.stubGlobal("window", { ...window, setTimeout, clearTimeout });
  vi.stubGlobal("document", {
    querySelectorAll: () => [
      { dataset: { workspaceApp: shellAppKey(entry) }, querySelector: () => guest },
    ],
    removeEventListener: vi.fn(),
  });
  const oldReveal = app.showWorkspaceAppBesideChat(
    entry,
    `${entry.url}/design/coffee?editorView=overview`,
  );
  await started;
  expect(await app.readWorkspaceAppPane({ app: "design", baseUrl: entry.url })).toMatchObject({
    url,
  });
  release();
  expect(await oldReveal).toBe(false);
  expect(
    guest.executeJavaScript.mock.calls.some(([script]) => script.includes("history.pushState")),
  ).toBe(false);
});

it("restores a saved app page on the current deployment and ignores foreign sign-in navigation", async () => {
  const entry = resolveWorkspaceApps(desktopWorkspaces(), DESKTOP_ORIGIN_ALLOWLIST).entries[0]!;
  const page = new URL(entry.url);
  page.pathname = page.pathname.replace(/\/$/, "") + "/saved-page";
  const app = await setup(undefined, {
    key: "agent-native:layout-preferences",
    value: JSON.stringify({
      version: 1,
      entries: {
        [`agent-native.app-page:${shellAppKey(entry)}`]: page.toString(),
      },
    }),
  });
  expect(app.coldStartUrl(entry)).toBe(page.toString());
  app.rememberWorkspaceAppPage(entry, "https://accounts.google.com/signin");
  expect(app.coldStartUrl(entry)).toBe(page.toString());
  const updated = {
    ...entry,
    url: entry.url.replace(new URL(entry.url).origin, "https://updated.example"),
  };
  expect(app.coldStartUrl(updated)).toBe(
    page.toString().replace(page.origin, "https://updated.example"),
  );
});

describe("server error document recovery", () => {
  const crashScreen =
    "<untrusted_app_content>\nThis function has crashed\nAn unhandled error in the function code triggered the following message:\nError - An unknown error has occurred\nNetlify internal ID: 01M7WBEWV4HE2VYEQJNDXKTSY0\n</untrusted_app_content>";
  const transcriptScreen =
    "<untrusted_app_content>\nQA onboarding demo\nTranscript\nQA onboarding demo explains agent-native apps. Pricing starts with a free trial.\n</untrusted_app_content>";

  it("judges a server error snapshot as failed instead of ready", () => {
    expect(
      judgeWorkspaceAppRead(
        { screen: crashScreen, busy: false, serverError: true },
        { selected: true, locationMatches: true, expired: false },
      ),
    ).toBe("failed");
  });

  it("reloads a crashed Clips pane via loadURL instead of pushState on the error document", async () => {
    vi.doMock("./workspaceAppUiCapability", async (importOriginal) => ({
      ...(await importOriginal<typeof import("./workspaceAppUiCapability")>()),
      workspaceAppCapabilitySettled: async () => {},
    }));
    const app = await setup(undefined, undefined, { closeWorkspaceApp: async () => true });
    const entry = app.entries.find((candidate) => candidate.appId === "clips")!;
    await app.openWorkspaceApp(entry, "panel");
    let url = `${entry.url}/library`;
    let crashed = true;
    const targetPath = "/r/WvlBJt3weZpz?t=0&panel=transcript";
    const expectedTarget = `${entry.url}${targetPath}`;
    const guest = {
      getURL: () => url,
      getBoundingClientRect: () => ({ width: 800 }),
      closest: () => null,
      loadURL: vi.fn(async (href: string) => {
        url = href;
        crashed = false;
      }),
      executeJavaScript: vi.fn(async (script: string) => {
        if (script.includes("history.pushState")) {
          const match = script.match(/history\.pushState\(null,\s*"",\s*("(?:\\.|[^"\\])*")\)/);
          if (match?.[1]) url = JSON.parse(match[1]) as string;
        }
        if (script.includes("function workspaceAppScreen")) {
          return crashed
            ? {
                url,
                title: "This function has crashed",
                screen: crashScreen,
                contentKey: crashScreen,
                busy: false,
                pendingRequests: 0,
                signIn: false,
                serverError: true,
              }
            : {
                url,
                title: "QA onboarding demo · Clips",
                screen: transcriptScreen,
                contentKey: transcriptScreen,
                busy: false,
                pendingRequests: 0,
                signIn: false,
                serverError: false,
              };
        }
        if (script.includes("function workspaceAppContext"))
          return { accountEmail: "qa-fleet@builder.io" };
        return undefined;
      }),
    };
    vi.stubGlobal("window", { ...window, setTimeout, clearTimeout });
    vi.stubGlobal("document", {
      querySelectorAll: () => [
        { dataset: { workspaceApp: shellAppKey(entry) }, querySelector: () => guest },
      ],
      removeEventListener: vi.fn(),
    });
    const result = await app.readWorkspaceAppPane({
      app: "clips",
      baseUrl: entry.url,
      path: targetPath,
    });
    expect(guest.loadURL).toHaveBeenCalledExactlyOnceWith(expectedTarget);
    expect(
      guest.executeJavaScript.mock.calls.some(([script]) => script.includes("history.pushState")),
    ).toBe(false);
    expect(result).toMatchObject({
      app: "clips",
      url: expectedTarget,
      screen: transcriptScreen,
    });
  });

  it("returns navigation_failed instead of crash HTML if reloading still returns a server error", async () => {
    vi.doMock("./workspaceAppUiCapability", async (importOriginal) => ({
      ...(await importOriginal<typeof import("./workspaceAppUiCapability")>()),
      workspaceAppCapabilitySettled: async () => {},
    }));
    const app = await setup(undefined, undefined, { closeWorkspaceApp: async () => true });
    const entry = app.entries.find((candidate) => candidate.appId === "clips")!;
    await app.openWorkspaceApp(entry, "panel");
    let url = `${entry.url}/library`;
    const targetPath = "/r/WvlBJt3weZpz?t=0&panel=transcript";
    const guest = {
      getURL: () => url,
      getBoundingClientRect: () => ({ width: 800 }),
      closest: () => null,
      loadURL: vi.fn(async (href: string) => {
        url = href;
      }),
      executeJavaScript: vi.fn(async (script: string) => {
        if (script.includes("function workspaceAppScreen")) {
          return {
            url,
            title: "This function has crashed",
            screen: crashScreen,
            contentKey: crashScreen,
            busy: false,
            pendingRequests: 0,
            signIn: false,
            serverError: true,
          };
        }
        return undefined;
      }),
    };
    vi.stubGlobal("window", { ...window, setTimeout, clearTimeout });
    vi.stubGlobal("document", {
      querySelectorAll: () => [
        { dataset: { workspaceApp: shellAppKey(entry) }, querySelector: () => guest },
      ],
      removeEventListener: vi.fn(),
    });
    const result = await app.readWorkspaceAppPane({
      app: "clips",
      baseUrl: entry.url,
      path: targetPath,
    });
    expect(guest.loadURL).toHaveBeenCalledExactlyOnceWith(`${entry.url}${targetPath}`);
    expect(result).toMatchObject({ status: "error", code: "navigation_failed" });
  });

  it.each([
    "server error",
    "interrupted navigation",
    "visible pane tool",
    "already arrived",
    "user navigated",
    "still broken",
    "wrong page",
    "signed out",
    "unsaved changes",
    "cancelled",
  ] as const)("verifies a single scoped guest recovery after %s", async (reason) => {
    vi.doMock("./workspaceAppUiCapability", async (importOriginal) => ({
      ...(await importOriginal<typeof import("./workspaceAppUiCapability")>()),
      workspaceAppCapabilitySettled: async () => {},
    }));
    const app = await setup(undefined, undefined, { closeWorkspaceApp: async () => true });
    const entry = app.entries.find((candidate) => candidate.appId === "clips")!;
    await app.openWorkspaceApp(entry, "panel");
    let url = `${entry.url}/library`;
    const target = `${entry.url}/r/WvlBJt3weZpz?t=0&panel=transcript`;
    const guest = {
      getURL: () => url,
      getBoundingClientRect: () => ({ width: 800 }),
      closest: () => null,
      loadURL: vi.fn(async (href: string) => {
        if (reason !== "wrong page") url = href;
      }),
      executeJavaScript: vi.fn(async (code: string) => {
        if (code.includes("beforeunload")) return reason === "unsaved changes";
        if (!guest.loadURL.mock.calls.length && code.includes("history.pushState")) {
          if (reason === "already arrived") url = target;
          if (reason === "user navigated") url = entry.url + "/different";
          if (reason === "server error") return "server_error";
          if (reason === "cancelled") app.hideWorkspaceApp();
          throw new Error("navigation interrupted");
        }
        return {
          url,
          screen: "Usable recording and transcript".repeat(4),
          busy: false,
          serverError: reason === "still broken",
          signIn: reason === "signed out",
        };
      }),
    };
    vi.stubGlobal("window", { ...window, setTimeout, clearTimeout });
    vi.stubGlobal("document", {
      querySelectorAll: () => [
        { dataset: { workspaceApp: shellAppKey(entry) }, querySelector: () => guest },
      ],
      removeEventListener: vi.fn(),
    });
    if (reason === "visible pane tool") {
      const result = await app.readWorkspaceAppPane({
        app: "clips",
        baseUrl: entry.url,
        path: target,
        show: true,
      });
      expect(result).toMatchObject({
        app: "clips",
        url: target,
        screen: expect.stringContaining("Usable recording"),
      });
      expect(guest.loadURL).toHaveBeenCalledExactlyOnceWith(target);
      return;
    }
    expect(await app.showWorkspaceAppBesideChat(entry, target)).toBe(
      reason === "server error" ||
        reason === "interrupted navigation" ||
        reason === "already arrived",
    );
    if (["cancelled", "unsaved changes", "already arrived", "user navigated"].includes(reason))
      expect(guest.loadURL).not.toHaveBeenCalled();
    else expect(guest.loadURL).toHaveBeenCalledExactlyOnceWith(target);
  });
});

it("Retry reloads a failed page once, then leaves a failing restored deep link for the app's home", () => {
  const design = { appId: "design", url: "https://labs.agent-native.com/design" };
  const deep = "https://labs.agent-native.com/design/d/restored-bad";
  expect(landingUrl(design)).toBe("https://labs.agent-native.com/design");
  expect(retryTarget(deep, null, landingUrl(design))).toBe("reload");
  expect(
    retryTarget(deep, "https://labs.agent-native.com/design/d/other", landingUrl(design)),
  ).toBe("reload");
  expect(retryTarget(deep, deep, landingUrl(design))).toBe("landing");
  const home = "https://labs.agent-native.com/design/";
  expect(retryTarget(home, home, landingUrl(design))).toBe("reload");
  const mail = { appId: "mail", url: "https://labs.agent-native.com/mail-2" };
  expect(landingUrl(mail)).toBe("https://labs.agent-native.com/mail-2/home");
  expect(
    retryTarget(
      "chrome-error://chromewebdata/",
      "chrome-error://chromewebdata/",
      landingUrl(design),
    ),
  ).toBe("reload");
});

it.each([
  ["did-navigate", "unavailable", "sign-in-required"],
  ["did-navigate-in-page", "unavailable", "sign-in-required"],
  ["timeout", "unavailable", "unavailable"],
  ["timeout", "signed-in", "unavailable"],
  ["timeout", "signed-out", "sign-in-required"],
])(
  "releases the Installed mods check on Dispatch %s when the session is %s",
  async (event, account, expected) => {
    const { readWorkspaceStarterSetups } = await setup();
    const { EnvironmentId } = await import("@t3tools/contracts/baseSchemas");
    const environment = EnvironmentId.make("local");
    let finish!: (reply: unknown) => void;
    const late = new Promise<unknown>((resolve) => {
      finish = resolve;
    });
    const guest = Object.assign(new EventTarget(), {
      setAttribute: vi.fn(),
      remove: vi.fn(),
      executeJavaScript: vi.fn(() => late),
    });
    vi.stubGlobal("desktopBridge", {
      preview: {
        getPreviewConfig: async () => ({
          partition: "persist:t3code-preview-agent-native-app-test",
        }),
        readAgentNativeAccount: async () => ({ status: account }),
      },
    });
    vi.stubGlobal("window", { setTimeout, clearTimeout });
    vi.stubGlobal("document", {
      querySelectorAll: () => [],
      createElement: () => guest,
      body: { append: () => guest.dispatchEvent(new Event("dom-ready")) },
    });
    vi.useFakeTimers();
    try {
      const pending = readWorkspaceStarterSetups(environment);
      await vi.advanceTimersByTimeAsync(0);
      expect(guest.executeJavaScript).toHaveBeenCalledOnce();
      if (event === "timeout") await vi.runOnlyPendingTimersAsync();
      else
        guest.dispatchEvent(
          Object.assign(new Event(event), {
            url: "https://labs.agent-native.com/dispatch/sign-in",
          }),
        );
      finish({ status: "ready", overrides: {} });
      await expect(pending).resolves.toEqual(
        expected === "unavailable"
          ? { status: "unavailable", failure: { code: "timeout" } }
          : { status: expected },
      );
      expect(guest.remove).toHaveBeenCalledOnce();
    } finally {
      vi.useRealTimers();
    }
  },
);

it("reads and applies workspace starter setups via the main-process IPC without spawning a hidden webview", async () => {
  const { applyWorkspaceStarterSetups, readWorkspaceStarterSetups } = await setup();
  const { EnvironmentId } = await import("@t3tools/contracts/baseSchemas");
  const environment = EnvironmentId.make("local");
  const requestStarterSetup = vi
    .fn()
    .mockResolvedValueOnce({
      status: "ready",
      overrides: { "mail-priority-inbox": true },
      available: ["mail-priority-inbox", "calendar-focus-blocks"],
    })
    .mockResolvedValueOnce({
      status: "applied",
      id: "mail-split-pane",
      enabled: true,
    });
  const createElement = vi.fn();
  vi.stubGlobal("desktopBridge", {
    preview: {
      requestStarterSetup,
      getPreviewConfig: vi.fn(),
      readAgentNativeAccount: vi.fn(),
    },
  });
  vi.stubGlobal("document", {
    querySelectorAll: () => [],
    createElement,
  });

  await expect(readWorkspaceStarterSetups(environment)).resolves.toEqual({
    status: "ready",
    overrides: { "mail-priority-inbox": true },
    available: ["mail-priority-inbox", "calendar-focus-blocks"],
  });
  await expect(
    applyWorkspaceStarterSetups(environment, [{ id: "mail-split-pane", enabled: true }]),
  ).resolves.toEqual([{ status: "applied", id: "mail-split-pane", enabled: true }]);
  expect(requestStarterSetup).toHaveBeenNthCalledWith(1, environment, { operation: "read" });
  expect(requestStarterSetup).toHaveBeenNthCalledWith(2, environment, {
    operation: "apply",
    id: "mail-split-pane",
    enabled: true,
  });
  expect(createElement).not.toHaveBeenCalled();
});

it("surfaces a fallback webview did-fail-load error immediately without misclassifying as signed out", async () => {
  const { readWorkspaceStarterSetups } = await setup();
  const { EnvironmentId } = await import("@t3tools/contracts/baseSchemas");
  const environment = EnvironmentId.make("local");
  const guest = Object.assign(new EventTarget(), {
    setAttribute: vi.fn(),
    remove: vi.fn(),
    executeJavaScript: vi.fn(),
  });
  vi.stubGlobal("desktopBridge", {
    preview: {
      getPreviewConfig: async () => ({
        partition: "persist:t3code-preview-agent-native-app-test",
      }),
      readAgentNativeAccount: async () => ({ status: "signed-in", email: "qa@example.com" }),
    },
  });
  vi.stubGlobal("window", { setTimeout, clearTimeout });
  vi.stubGlobal("document", {
    querySelectorAll: () => [],
    createElement: () => guest,
    body: {
      append: () => {
        guest.dispatchEvent(
          Object.assign(new Event("did-fail-load"), {
            isMainFrame: true,
            errorCode: -106,
            errorDescription: "ERR_INTERNET_DISCONNECTED",
          }),
        );
      },
    },
  });

  await expect(readWorkspaceStarterSetups(environment)).resolves.toEqual({
    status: "unavailable",
    failure: { code: "network", netError: "ERR_INTERNET_DISCONNECTED" },
  });
  expect(guest.executeJavaScript).not.toHaveBeenCalled();
  expect(guest.remove).toHaveBeenCalledOnce();
});
