// oxlint-disable effecttsgo/node-builtin-import -- Probe isolated test executables without touching developer installations.
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { expect, it, vi } from "vite-plus/test";
import { createT3BuildTools } from "./T3BuildTools.ts";

const downloadSizes = new Map([
  ["darwin-arm64", { all: 145_712_427, gitAndPnpm: 87_394_055 }],
  ["darwin-x64", { all: 153_399_587, gitAndPnpm: 93_585_457 }],
  ["linux-arm64", { all: 113_194_150, gitAndPnpm: 50_057_550 }],
  ["linux-x64", { all: 158_312_715, gitAndPnpm: 94_456_765 }],
]);
const expected = downloadSizes.get(
  `${HostProcess.Platform.defaultValue()}-${HostProcess.Architecture.defaultValue()}`,
);

it("keeps the Node 24 daemon runtime separate from Node 26 editors", async () => {
  await using root = await NodeFSP.mkdtempDisposable(NodePath.join(NodeOS.tmpdir(), "node-tools-"));
  const bin = NodePath.join(root.path, "node");
  const env = { PATH: root.path };
  await NodeFSP.writeFile(bin, "#!/bin/sh\necho v24.24.0\n", { mode: 0o755 });
  expect(await createT3BuildTools(root.path, env, undefined, 24).find("node")).toBe(bin);
  expect(await createT3BuildTools(root.path, env).find("node")).toBeUndefined();
});

it("selects Intel archives before consent and rejects corrupt downloads", async () => {
  await using root = await NodeFSP.mkdtempDisposable(
    NodePath.join(NodeOS.tmpdir(), "intel-tools-"),
  );
  vi.resetModules();
  const HostProcess = await import("@t3tools/shared/HostProcess");
  using _platform = vi.spyOn(HostProcess.Platform, "defaultValue").mockReturnValue("darwin");
  using _arch = vi.spyOn(HostProcess.Architecture, "defaultValue").mockReturnValue("x64");
  const intel = await import("./T3BuildTools.ts");
  const tools = intel.createT3BuildTools(root.path, { PATH: "" });
  const confirm = vi.fn(async () => false);
  const request = vi.fn(async (_url: string) => new Response("bad data"));
  vi.stubGlobal("fetch", request);
  try {
    await expect(tools.ensure(true, confirm)).rejects.toThrow("cancelled");
    expect(confirm).toHaveBeenCalledWith(expect.objectContaining({ downloadBytes: 153_399_587 }));
    expect(request).not.toHaveBeenCalled();
    await expect(tools.ensure(true, async () => true)).rejects.toThrow("checksum");
    expect(request.mock.calls.map(([url]) => url.split("/").pop()).sort()).toEqual([
      "dugite-native-v2.56.1-238326e-macOS-x64.tar.gz",
      "exe.darwin-x64-12.26.0.tgz",
      "node-v26.14.0-darwin-x64.tar.gz",
    ]);
    expect(await NodeFSP.readdir(root.path)).toEqual([]);
  } finally {
    vi.unstubAllGlobals();
    vi.resetModules();
  }
});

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
      downloadBytes: expected?.all,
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
    downloadBytes: expected?.gitAndPnpm,
  });
  await probe("git", "git version 2.38.0 (Apple Git)");
  await probe("pnpm", "12.26.0");
  await tools.ensure(false, confirm);
  expect(confirm).toHaveBeenCalledOnce();
  expect((await tools.command("git")).program).toBe(NodePath.join(root.path, "git"));
  await expect(tools.ensure(true, confirm)).rejects.toThrow("cancelled");
  expect(confirm).toHaveBeenLastCalledWith({ tools: [], downloadBytes: 0, dependencies: true });
});

it.each([
  {
    arch: "x64" as const,
    expectedBytes: 158_312_715,
    expectedFiles: [
      "dugite-native-v2.56.1-238326e-ubuntu-x64.tar.gz",
      "exe.linux-x64-12.26.0.tgz",
      "node-v26.14.0-linux-x64.tar.gz",
    ],
  },
  {
    arch: "arm64" as const,
    expectedBytes: 113_194_150,
    expectedFiles: [
      "dugite-native-v2.56.1-238326e-ubuntu-arm64.tar.gz",
      "exe.linux-arm64-12.26.0.tgz",
      "node-v26.14.0-linux-arm64.tar.gz",
    ],
  },
])(
  "selects pinned Linux $arch archives before consent and rejects corrupt downloads",
  async ({ arch, expectedBytes, expectedFiles }) => {
    await using root = await NodeFSP.mkdtempDisposable(
      NodePath.join(NodeOS.tmpdir(), `linux-${arch}-tools-`),
    );
    vi.resetModules();
    const HostProcess = await import("@t3tools/shared/HostProcess");
    using _platform = vi.spyOn(HostProcess.Platform, "defaultValue").mockReturnValue("linux");
    using _arch = vi.spyOn(HostProcess.Architecture, "defaultValue").mockReturnValue(arch);
    const linux = await import("./T3BuildTools.ts");
    const tools = linux.createT3BuildTools(root.path, { PATH: "" });
    const confirm = vi.fn(async () => false);
    const request = vi.fn(async (_url: string) => new Response("bad data"));
    vi.stubGlobal("fetch", request);
    try {
      await expect(tools.ensure(true, confirm)).rejects.toThrow("cancelled");
      expect(confirm).toHaveBeenCalledWith(
        expect.objectContaining({ downloadBytes: expectedBytes }),
      );
      expect(request).not.toHaveBeenCalled();
      await expect(tools.ensure(true, async () => true)).rejects.toThrow("checksum");
      expect(request.mock.calls.map(([url]) => url.split("/").pop()).sort()).toEqual(expectedFiles);
      expect(await NodeFSP.readdir(root.path)).toEqual([]);
    } finally {
      vi.unstubAllGlobals();
      vi.resetModules();
    }
  },
);
