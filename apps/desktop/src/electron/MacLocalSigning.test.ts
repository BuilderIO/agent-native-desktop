import { afterEach, expect, it, vi } from "vite-plus/test";
import { mayPromptForKeychain } from "./MacLocalSigning.ts";

afterEach(() => {
  vi.unstubAllEnvs();
});

const service = "Test Safe Storage";
it("checks for existing storage metadata only for ad hoc updates", async () => {
  vi.stubEnv("AGENT_NATIVE_CODESIGN_IDENTITY", undefined);
  const run = vi.fn(async () => ({ stdout: "" }));
  await expect(mayPromptForKeychain(run, service)).resolves.toBe(true);
  expect(run.mock.calls).toEqual([
    ["/usr/bin/security", ["find-identity", "-v", "-p", "codesigning"], { timeout: 1500 }],
    ["/usr/bin/security", ["find-generic-password", "-s", service], { timeout: 1500 }],
  ]);
});

it("does not warn for a reusable signing identity", async () => {
  vi.stubEnv("AGENT_NATIVE_CODESIGN_IDENTITY", undefined);
  const run = vi.fn(async () => ({ stdout: "1) " + "A".repeat(40) + ' "Agent Native Local"' }));
  await expect(mayPromptForKeychain(run, service)).resolves.toBe(false);
  expect(run).toHaveBeenCalledTimes(1);
});

it("does not warn if the app has never stored anything", async () => {
  vi.stubEnv("AGENT_NATIVE_CODESIGN_IDENTITY", "-");
  const run = vi.fn().mockRejectedValue(new Error("item not found"));
  await expect(mayPromptForKeychain(run, service)).resolves.toBe(false);
});

it("omits the notice when the signing identity check is unavailable", async () => {
  vi.stubEnv("AGENT_NATIVE_CODESIGN_IDENTITY", undefined);
  const run = vi.fn().mockRejectedValueOnce(new Error("unavailable"));
  await expect(mayPromptForKeychain(run, service)).resolves.toBe(false);
  expect(run).toHaveBeenCalledOnce();
});
