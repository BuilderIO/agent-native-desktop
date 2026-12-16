import { afterEach, expect, it, vi } from "vite-plus/test";

vi.mock("@agent-native/shell", () => ({
  selectedWorkspaceAppKey: () => null,
  hideWorkspaceApp: vi.fn(),
}));
vi.mock("~/shortcuts/dispatcher", () => ({ dispatchMenuAction: vi.fn() }));
vi.mock("~/lib/utils", () => ({ randomUUID: () => "fixture" }));
vi.mock("react", async (load) => ({
  ...(await load<typeof import("react")>()),
  useSyncExternalStore: (_subscribe: unknown, snapshot: () => unknown) => snapshot(),
}));

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
});

async function fixture() {
  const opening = Promise.withResolvers<{ version: string }>();
  const source = vi.fn((_request: { action: string }) => opening.promise);
  vi.stubGlobal("launcherPackages", { source, t3Supported: true });
  const storage = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => storage.set(key, value),
  });
  vi.stubGlobal("window", { dispatchEvent: vi.fn(), localStorage });
  const { restoreThreadTab } = await import("./ThreadTabs");
  const { useLibrary: snapshot, rememberNativeInstall, acquire, t3App } = await import("./library");
  rememberNativeInstall("t3", "1");
  const ready = async () => {
    opening.resolve({ version: "1" });
    await vi.waitFor(() => expect(snapshot().busy).toBeNull());
  };
  return { source, snapshot, restoreThreadTab, ready, openFromHome: () => acquire(t3App, "open") };
}

it.each(["before", "after"] as const)(
  "restores the latest T3 Recent selected %s the first chat finishes opening",
  async (when) => {
    const { source, snapshot, restoreThreadTab, ready } = await fixture();
    restoreThreadTab("css-chat", "editor:t3", true);
    if (when === "after") await ready();
    restoreThreadTab("t3", "editor:t3", false);
    if (when === "before") await ready();
    expect(snapshot()).toMatchObject({
      active: "t3",
      sideChat: true,
      panel: null,
      appPaneHidden: false,
      tabs: [{ app: { id: "t3" } }],
    });
    expect(source).toHaveBeenCalledExactlyOnceWith({ action: "open" });
    restoreThreadTab("css-chat", "editor:t3", true);
    expect(snapshot().panel).toBe("chat");
    expect(source).toHaveBeenCalledTimes(1);
  },
);

it("keeps a newer plain chat selected and lets My Apps open T3", async () => {
  const { source, snapshot, restoreThreadTab, ready, openFromHome } = await fixture();
  restoreThreadTab("css-chat", "editor:t3", true);
  restoreThreadTab("plain", null, true);
  await ready();
  expect(snapshot().active).toBeNull();
  await openFromHome();
  expect(snapshot()).toMatchObject({ active: "t3", appPaneHidden: false, sideChat: false });
  expect(snapshot().tabs).toHaveLength(1);
  expect(source.mock.calls).toEqual([[{ action: "open" }], [{ action: "open" }]]);
});

it("respects a hidden pane on the latest Recent while T3 is still opening", async () => {
  const { source, snapshot, restoreThreadTab, ready } = await fixture();
  restoreThreadTab("t3", "editor:t3", false);
  restoreThreadTab("css-chat", null, true, "editor:t3");
  await ready();
  expect(snapshot()).toMatchObject({ active: "t3", appPaneHidden: true, panel: "chat" });
  expect(source).toHaveBeenCalledTimes(1);
});

it("honors a return to T3 through a plain chat while the old selection is opening", async () => {
  const { source, snapshot, restoreThreadTab, ready } = await fixture();
  restoreThreadTab("css-chat", "editor:t3", true);
  restoreThreadTab("plain", null, true);
  restoreThreadTab("t3", "editor:t3", false);
  await ready();
  expect(snapshot()).toMatchObject({
    active: "t3",
    sideChat: true,
    panel: null,
    appPaneHidden: false,
  });
  expect(snapshot().tabs).toHaveLength(1);
  expect(source.mock.calls).toEqual([[{ action: "open" }], [{ action: "open" }]]);
});

it("leaves a failed shared open for explicit retry", async () => {
  const { source, snapshot, restoreThreadTab, ready } = await fixture();
  source.mockRejectedValueOnce(new Error("Could not open T3"));
  restoreThreadTab("css-chat", "editor:t3", true);
  restoreThreadTab("t3", "editor:t3", false);
  await ready();
  expect(snapshot().error).toBeTruthy();
  expect(snapshot().tabs).toHaveLength(0);
  expect(source).toHaveBeenCalledTimes(1);
});
