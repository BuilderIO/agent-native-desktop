import { afterEach, describe, expect, it, vi } from "vite-plus/test";

async function startup(env: string, stored: string | null) {
  vi.resetModules();
  vi.stubEnv("VITE_AGENT_NATIVE_LAUNCHER", env);
  vi.stubGlobal("localStorage", {
    getItem(key: string) {
      return key === "agent-native:launcher-preview" ? stored : null;
    },
  });
  return import("./appLauncher");
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.resetModules();
});

describe("launcher chat appearance", () => {
  it("follows the provider by default and remembers the chosen style across restarts", async () => {
    const storage = new Map<string, string>();
    const localStorage = {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => storage.set(key, value),
    };
    vi.stubGlobal("window", { localStorage, dispatchEvent: vi.fn() });
    const { readLauncherChatStyle, setLauncherChatStyle } = await import("./appLauncher");
    expect(readLauncherChatStyle()).toBe("auto");
    for (const style of ["claude", "chatgpt", "native", "auto"] as const) {
      setLauncherChatStyle(style);
      vi.resetModules();
      expect((await import("./appLauncher")).readLauncherChatStyle()).toBe(style);
    }
    expect([...storage.keys()]).toEqual(["agent-native:launcher-chat-style"]);
  });
});

it("remembers Explore without AI until a provider is connected, including after a restart", async () => {
  const storage = new Map<string, string>();
  const localStorage = {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => storage.set(key, value),
  };
  vi.stubGlobal("localStorage", localStorage);
  vi.stubGlobal("window", { localStorage, dispatchEvent: vi.fn() });
  expect((await import("./appLauncher")).exploringWithoutAI()).toBe(false);
  for (const choice of [true, false]) {
    (await import("./appLauncher")).setExploringWithoutAI(choice);
    vi.resetModules();
    expect((await import("./appLauncher")).exploringWithoutAI()).toBe(choice);
  }
});

describe("launcher startup", () => {
  const home = { pathname: "/", search: {} };

  it.each([
    ["", null],
    ["", "0"],
    ["1", null],
    ["", "1"],
  ])("opens Apps only on the plain index (build %s, local %s)", async (env, stored) => {
    const { isLauncherIndex } = await startup(env!, stored);
    expect(isLauncherIndex(home)).toBe(true);
    expect(isLauncherIndex({ ...home, search: { newThread: true } })).toBe(false);
    for (const pathname of ["/welcome", "/settings", "/mods", "/local/thread-123", "/draft/abc"]) {
      expect(isLauncherIndex({ ...home, pathname })).toBe(false);
    }
  });

  it("opens the desktop launcher without a Labs choice and keeps first-run setup", async () => {
    vi.stubGlobal("launcherPackages", { ensure: vi.fn(), enabledByDefault: true });
    const launcher = await startup("", null);
    expect(launcher.isLauncherIndex(home)).toBe(true);
    expect(launcher.skipLauncherSetup()).toBe(false);
    expect(launcher.isLauncherIndex({ ...home, search: { newThread: true } })).toBe(false);
    expect(launcher.isLauncherIndex({ ...home, pathname: "/local/thread-123" })).toBe(false);
    // A saved opt-out from the removed Labs switch no longer selects the old chat landing page.
    for (const stored of ["0", "invalid", "1"]) {
      expect((await startup("", stored)).isLauncherIndex(home)).toBe(true);
    }
    expect((await startup("1", "0")).isLauncherIndex(home)).toBe(true);
    expect((await startup("", "0")).skipLauncherSetup()).toBe(false);
    expect((await startup("", "1")).skipLauncherSetup()).toBe(true);
    expect((await startup("1", null)).skipLauncherSetup()).toBe(true);
  });

  it("does not break startup when storage access is blocked", async () => {
    vi.stubGlobal("launcherPackages", { ensure: vi.fn(), enabledByDefault: true });
    vi.stubEnv("VITE_AGENT_NATIVE_LAUNCHER", "");
    vi.stubGlobal("localStorage", {
      getItem() {
        throw new Error("Storage disabled");
      },
    });
    expect((await import("./appLauncher")).isLauncherIndex(home)).toBe(true);
  });
});

it("only offers the desktop store with a working bridge", async () => {
  const launcher = await import("./appLauncher");
  expect(launcher.hasDesktopStore()).toBe(false);
  vi.stubGlobal("launcherPackages", { ensure: vi.fn() });
  expect(launcher.hasDesktopStore()).toBe(true);
});
