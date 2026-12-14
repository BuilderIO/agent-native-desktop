import { afterEach, expect, it, vi } from "vite-plus/test";

afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetModules();
});

it.each([
  [undefined, true],
  ["1", true],
  ["0", false],
])("launcher flag %s is %s", async (value, expected) => {
  vi.unstubAllEnvs();
  if (value !== undefined) vi.stubEnv("EXPO_PUBLIC_AGENT_NATIVE_LAUNCHER", value);
  vi.resetModules();
  expect((await import("./launcherEnabled")).launcherEnabled).toBe(expected);
});
