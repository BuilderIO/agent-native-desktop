// oxlint-disable effecttsgo/node-builtin-import -- Isolate build-tool discovery from the developer's Mac.
import * as HostProcess from "@t3tools/shared/HostProcess";
import { editorSourceById } from "@agent-native/shell/editorSources";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { expect, it, vi } from "vite-plus/test";
import { createEditorBuildTools } from "./EditorBuildTools.ts";

const fixture = vi.hoisted(() => ({ root: "" }));
vi.mock("node:fs/promises", async (original) => {
  const fs = await original<typeof import("node:fs/promises")>();
  return {
    ...fs,
    access: async (path: string, mode?: number) => {
      if (!path.startsWith(fixture.root + NodePath.sep)) throw new Error("Outside the fixture");
      return fs.access(path, mode);
    },
    lstat: async (path: string, options?: { bigint?: boolean }) => {
      if (!path.startsWith(fixture.root + NodePath.sep) && path !== fixture.root)
        throw Object.assign(new Error("Outside the fixture"), { code: "ENOENT" });
      return fs.lstat(path, options);
    },
  };
});

it("offers private PostHog tools on Node 18 without pnpm, cleans failed downloads and retries", async () => {
  await using tmp = await NodeFSP.mkdtempDisposable(
    NodePath.join(NodeOS.tmpdir(), "posthog-tools-"),
  );
  fixture.root = tmp.path;
  const spec = editorSourceById("posthog")!;
  const bin = NodePath.join(tmp.path, "bin");
  const root = NodePath.join(tmp.path, "managed");
  await NodeFSP.mkdir(bin);
  const tool = (name: string, version: string) =>
    NodeFSP.writeFile(NodePath.join(bin, name), '#!/bin/sh\necho "' + version + '"\n', {
      mode: 0o755,
    });
  await tool("git", "git version 2.45.0");
  await tool("node", "v18.15.0");
  const tools = createEditorBuildTools(root, { PATH: bin }, { autoInstall: true });
  const confirm = vi.fn(async () => false);
  const request = vi.fn(async (_url: string) => new Response("interrupted"));
  vi.stubGlobal("fetch", request);
  try {
    await expect(tools.ensure(spec, true, confirm)).rejects.toThrow("cancelled");
    expect(confirm).toHaveBeenCalledExactlyOnceWith({
      appId: "posthog",
      appName: "PostHog",
      tools: ["Node.js", "pnpm"],
      downloadBytes: expect.any(Number),
      checkout: true,
    });
    expect(request).not.toHaveBeenCalled();
    await expect(tools.ensure(spec, true, async () => true)).rejects.toThrow("checksum");
    const host = `${HostProcess.Platform.defaultValue()}-${HostProcess.Architecture.defaultValue()}`;
    expect(request.mock.calls.map(([url]) => url.split("/").pop()).sort()).toEqual([
      `exe.${host}-12.26.0.tgz`,
      `node-v26.14.0-${host}.tar.gz`,
    ]);
    expect(await NodeFSP.readdir(root)).toEqual([]);
    await tool("node", "v26.14.0");
    await tool("pnpm", "11.28.5");
    confirm.mockResolvedValue(true);
    await tools.ensure(spec, true, confirm);
    expect(confirm).toHaveBeenLastCalledWith(
      expect.objectContaining({ tools: [], downloadBytes: 0, checkout: true }),
    );
    await tools.ensure(spec, false, confirm);
    expect(confirm).toHaveBeenCalledTimes(2);
    expect((await tools.command(spec, "node")).program).toBe(NodePath.join(bin, "node"));
    expect((await tools.command(spec, "pnpm")).program).toBe(NodePath.join(bin, "pnpm"));
    expect(request).toHaveBeenCalledTimes(2);
  } finally {
    vi.unstubAllGlobals();
  }
});
