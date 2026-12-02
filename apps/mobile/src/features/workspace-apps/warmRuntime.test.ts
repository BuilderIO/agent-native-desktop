import { afterEach, expect, it, vi } from "vite-plus/test";

const fixture = vi.hoisted(() => ({
  hydratePins: vi.fn<() => Promise<void>>(),
  readPins: vi.fn(() => ["mail"]),
  readToken: vi.fn(async () => "test-session"),
}));

vi.mock("expo-device", () => ({ totalMemory: 3 * 1024 ** 3 }));
vi.mock("expo-network", () => ({
  getNetworkStateAsync: async () => ({ isConnected: true, type: "cellular" }),
  NetworkStateType: { WIFI: "wifi", ETHERNET: "ethernet" },
}));
vi.mock("react-native", () => ({
  AppState: { currentState: "active", addEventListener: () => ({ remove() {} }) },
}));
vi.mock("expo-file-system", () => ({
  File: class {
    exists = false;
  },
}));
vi.mock("../agent-native-chat/session", () => ({ readToken: fixture.readToken }));
vi.mock("./connectedWorkspacesStore", () => ({
  connectedWorkspacesStore: { hydrate: async () => {} },
}));
vi.mock("./lastAppUrlStore", () => ({
  lastAppUrlStore: {
    hydrate: async () => {},
    resolveInitialUrl: (_base: string, requested: string) => requested,
  },
}));
vi.mock("./mobileApps", () => ({
  getPhoneApps: () => [
    { app: "mail", baseUrl: "https://example.test/mail" },
    { app: "calendar", baseUrl: "https://example.test/calendar" },
  ],
}));
vi.mock("./pinnedAppsStore", () => ({
  pinnedAppsStore: { hydrate: fixture.hydratePins, getPinnedIds: fixture.readPins },
}));
vi.mock("./snapshotStorage", () => ({
  diskSnapshotStorage: { loadIndex: async () => [] },
  ensureSnapshotDirectory: () => "",
}));

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it("starts warming 1.5 seconds after the host mounts and waits for saved pins", async () => {
  vi.useFakeTimers();
  vi.stubGlobal("__DEV__", false);
  const hydrated = Promise.withResolvers<void>();
  fixture.hydratePins.mockReturnValue(hydrated.promise);
  const { appViewPool, installWorkspaceAppWarmUp } = await import("./warmRuntime");
  const dispose = installWorkspaceAppWarmUp();
  try {
    await vi.advanceTimersByTimeAsync(1499);
    expect(fixture.readToken).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(fixture.readToken).toHaveBeenCalledTimes(1);
    expect(appViewPool.getState().apps).toEqual([]);

    fixture.readPins.mockReturnValue(["calendar"]);
    hydrated.resolve();
    await vi.advanceTimersByTimeAsync(0);
    expect(appViewPool.getState().apps.map((app) => app.baseUrl)).toEqual([
      "https://example.test/calendar",
    ]);
  } finally {
    dispose();
  }
});
