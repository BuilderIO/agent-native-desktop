import type { AppleDeveloperDirectory } from "@t3tools/shared/shell";
import { expect, it, vi } from "vite-plus/test";
import { hasAppleTools, installAppleTools } from "./AppleTools.ts";

const folder = import.meta.dirname;
const missing = Object.assign(new Error("no developer directory"), { code: 2 });
const reply = (stdout: string) => ({ stdout, stderr: "" });

it("only checks the compiler after the shared probe selects a developer directory", async () => {
  const exec = vi.fn(async () => reply(""));
  const check = (status: "missing" | "unknown") =>
    hasAppleTools({}, undefined, { probe: async () => ({ status }), exec });
  expect(await check("missing")).toBe(false);
  expect(await check("unknown")).toBe(true);
  expect(exec).not.toHaveBeenCalled();
});

/** A Mac where `script` lists, per check, whether the tools work and Apple's installer is open. */
function mac(script: Array<"open" | "closed" | "no-clang" | "no-sdk" | "ready">) {
  const calls: string[] = [];
  let state: (typeof script)[number] = "closed";
  const probe = async (): Promise<AppleDeveloperDirectory> =>
    state === "open" || state === "closed"
      ? { status: "missing" }
      : { status: "selected", directory: folder };
  const exec = async (file: string, args: string[], env: NodeJS.ProcessEnv) => {
    const call = [file.split("/").pop(), args[0]].join(" ");
    calls.push(call);
    if (file === "/usr/bin/xcrun") {
      expect(env.DEVELOPER_DIR).toBe(folder);
      if (
        (call === "xcrun --find" && state === "no-clang") ||
        (call === "xcrun --show-sdk-path" && state === "no-sdk")
      )
        throw missing;
    }
    if (call === "pgrep -f") {
      const open = state === "open";
      state = script.shift() ?? state;
      if (!open) throw Object.assign(new Error("none"), { code: 1 });
    }
    if (call === "xcode-select --install") state = script.shift() ?? state;
    return reply("");
  };
  return { calls, tools: { probe, exec } };
}

it("continues by itself when Apple's installer finishes", async () => {
  const { calls, tools } = mac(["open", "open", "ready"]);
  const ask = vi.fn(async () => true);
  expect(await installAppleTools(ask, {}, new AbortController().signal, tools, 0)).toBe(true);
  expect(ask).toHaveBeenCalledOnce();
  // xcrun opens another install prompt while the tools are missing.
  expect(calls.indexOf("xcrun --find")).toBeGreaterThan(calls.lastIndexOf("pgrep -f"));
});

it.each([
  { state: "no-clang", check: "xcrun --find" },
  { state: "no-sdk", check: "xcrun --show-sdk-path" },
] as const)("asks again when the installer closes with $state", async ({ state, check }) => {
  const { calls, tools } = mac(["open", state]);
  const signal = new AbortController().signal;
  const ask = vi.fn(async () => false).mockResolvedValueOnce(true);
  expect(await installAppleTools(ask, {}, signal, tools, 0)).toBe(false);
  expect(ask).toHaveBeenCalledTimes(2);
  expect(calls).toContain(check);
  // A second Get sees the same unfinished installation after a restart.
  expect(await hasAppleTools({}, signal, tools)).toBe(false);
});

it("asks again after Apple's installer is closed and stops when declined", async () => {
  const { calls, tools } = mac(["open", "closed"]);
  const ask = vi
    .fn(async () => true)
    .mockResolvedValueOnce(true)
    .mockResolvedValueOnce(false);
  expect(await installAppleTools(ask, {}, new AbortController().signal, tools, 0)).toBe(false);
  expect(ask).toHaveBeenCalledTimes(2);
  expect(calls.filter((call) => call === "xcode-select --install")).toHaveLength(1);
});
