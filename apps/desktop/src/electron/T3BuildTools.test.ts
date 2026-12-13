// @effect-diagnostics nodeBuiltinImport:off -- Probe isolated test executables without touching developer installations.
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { expect, it, vi } from "vite-plus/test";
import { createT3BuildTools } from "./T3BuildTools.ts";

it("requests consent before downloading tools and never extracts a mismatched response", async () => {
  await using root = await NodeFSP.mkdtempDisposable(NodePath.join(NodeOS.tmpdir(), "t3 tools "));
  const tools = createT3BuildTools(root.path, { PATH: "" });
  const confirm = vi.fn(async () => false);
  const request = vi.fn(async () => new Response("not a pinned release"));
  vi.stubGlobal("fetch", request);
  try {
    expect(await tools.hasGit()).toBe(false);
    await expect(tools.ensure(true, confirm)).rejects.toThrow("cancelled");
    expect(confirm).toHaveBeenCalledWith({
      dependencies: true,
      tools: ["Git", "Node.js", "pnpm"],
      downloadBytes: 145_712_427,
    });
    expect(request).not.toHaveBeenCalled();
    await expect(tools.command("git")).rejects.toThrow("finish setting up");
    await expect(tools.ensure(true, async () => true)).rejects.toThrow("checksum");
    expect(await NodeFSP.readdir(root.path)).toEqual([]);
    await expect(tools.command("git")).rejects.toThrow("finish setting up");
  } finally {
    vi.unstubAllGlobals();
  }
});

it("uses only compatible local tools and prompts for missing dependencies separately", async () => {
  await using root = await NodeFSP.mkdtempDisposable(NodePath.join(NodeOS.tmpdir(), "t3 local "));
  const tools = createT3BuildTools(root.path, { PATH: root.path });
  const confirm = vi.fn(async () => false);
  const probe = (name: string, version: string) =>
    NodeFSP.writeFile(NodePath.join(root.path, name), `#!/bin/sh\necho "${version}"\n`, {
      mode: 0o755,
    });
  await probe("git", "git version 2.37.1");
  await probe("node", "v26.14.0");
  await probe("pnpm", "12.27.1");
  await expect(tools.ensure(false, confirm)).rejects.toThrow("cancelled");
  expect(confirm).toHaveBeenCalledWith({
    dependencies: false,
    tools: ["Git", "pnpm"],
    downloadBytes: 87_394_055,
  });
  await probe("git", "git version 2.38.0 (Apple Git)");
  await probe("pnpm", "12.26.0");
  await tools.ensure(false, confirm);
  expect(confirm).toHaveBeenCalledOnce();
  expect((await tools.command("git")).program).toBe(NodePath.join(root.path, "git"));
  await expect(tools.ensure(true, confirm)).rejects.toThrow("cancelled");
  expect(confirm).toHaveBeenLastCalledWith({ tools: [], downloadBytes: 0, dependencies: true });
});
