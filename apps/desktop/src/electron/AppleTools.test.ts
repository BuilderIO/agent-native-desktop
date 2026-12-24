import { expect, it, vi } from "vite-plus/test";
import { hasAppleTools, installAppleTools } from "./AppleTools.ts";

const folder = import.meta.dirname;
const missing = Object.assign(new Error("no developer directory"), { code: 2 });
const reply = (stdout: string) => ({ stdout, stderr: "" });

it("reports missing tools only when macOS says so", async () => {
  const check = (exec: () => Promise<{ stdout: string; stderr: string }>) =>
    hasAppleTools({}, undefined, exec);
  expect(await check(async () => reply(folder + "\n"))).toBe(true);
  expect(await check(async () => reply("/absent/Developer\n"))).toBe(false);
  expect(await check(() => Promise.reject(missing))).toBe(false);
  // A slow Mac ends the check without an answer. That must not change its build setup.
  const slow = Object.assign(new Error("timed out"), { code: null, killed: true });
  expect(await check(() => Promise.reject(slow))).toBe(true);
});

/** A Mac where `script` lists, per check, whether the tools work and Apple's installer is open. */
function mac(script: Array<"open" | "closed" | "partial" | "ready">) {
  const calls: string[] = [];
  let state: (typeof script)[number] = "closed";
  const exec = async (file: string, args: string[], env: NodeJS.ProcessEnv) => {
    const call = [file.split("/").pop(), args[0]].join(" ");
    calls.push(call);
    if (call === "xcode-select -p") {
      if (state !== "ready" && state !== "partial") throw missing;
      return reply(folder);
    }
    if (file === "/usr/bin/xcrun") {
      expect(env.DEVELOPER_DIR).toBe(folder);
      if (call === "xcrun --show-sdk-path" && state === "partial") throw missing;
    }
    if (call === "pgrep -f") {
      const open = state === "open";
      state = script.shift() ?? state;
      if (!open) throw Object.assign(new Error("none"), { code: 1 });
    }
    if (call === "xcode-select --install") state = script.shift() ?? state;
    return reply("");
  };
  return { calls, exec };
}

it("continues by itself when Apple's installer finishes", async () => {
  const { calls, exec } = mac(["open", "open", "ready"]);
  const ask = vi.fn(async () => true);
  expect(await installAppleTools(ask, {}, new AbortController().signal, exec, 0)).toBe(true);
  expect(ask).toHaveBeenCalledOnce();
  // xcrun opens another install prompt while the tools are missing.
  expect(calls.indexOf("xcrun --find")).toBeGreaterThan(calls.lastIndexOf("pgrep -f"));
});

it("asks again when the installer closes before the SDK is ready", async () => {
  const { calls, exec } = mac(["open", "partial"]);
  const signal = new AbortController().signal;
  const ask = vi.fn(async () => false).mockResolvedValueOnce(true);
  expect(await installAppleTools(ask, {}, signal, exec, 0)).toBe(false);
  expect(ask).toHaveBeenCalledTimes(2);
  expect(calls).toContain("xcrun --show-sdk-path");
  // A second Get sees the same unfinished installation after a restart.
  expect(await hasAppleTools({}, signal, exec)).toBe(false);
});

it("asks again after Apple's installer is closed and stops when declined", async () => {
  const { calls, exec } = mac(["open", "closed"]);
  const ask = vi
    .fn(async () => true)
    .mockResolvedValueOnce(true)
    .mockResolvedValueOnce(false);
  expect(await installAppleTools(ask, {}, new AbortController().signal, exec, 0)).toBe(false);
  expect(ask).toHaveBeenCalledTimes(2);
  expect(calls.filter((call) => call === "xcode-select --install")).toHaveLength(1);
});
