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

describe("launcher startup", () => {
  const home = { pathname: "/", search: {} };

  it("keeps the existing landing page by default and after opting out", async () => {
    expect((await startup("", null)).isLauncherHome(home)).toBe(false);
    expect((await startup("1", "0")).isLauncherHome(home)).toBe(false);
    expect((await startup("", "0")).isLauncherHome(home)).toBe(false);
  });

  it.each([
    ["1", null],
    ["", "1"],
  ])("opens Apps only on the plain index (build %s, local %s)", async (env, stored) => {
    const { isLauncherHome } = await startup(env!, stored);
    expect(isLauncherHome(home)).toBe(true);
    expect(isLauncherHome({ ...home, search: { newThread: true } })).toBe(false);
    for (const pathname of ["/welcome", "/settings", "/mods", "/local/thread-123", "/draft/abc"]) {
      expect(isLauncherHome({ ...home, pathname })).toBe(false);
    }
  });

  it("does not break startup when storage access is blocked", async () => {
    vi.stubEnv("VITE_AGENT_NATIVE_LAUNCHER", "");
    vi.stubGlobal("localStorage", {
      getItem() {
        throw new Error("Storage disabled");
      },
    });
    expect((await import("./appLauncher")).isLauncherHome(home)).toBe(false);
  });
});
