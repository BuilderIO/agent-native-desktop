// oxlint-disable effecttsgo/node-builtin-import -- Exercise the actual Studio upgrade in a disposable runtime.
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as buildTools from "./T3BuildTools.ts";
import { intelMac } from "./MacToolReleases.ts";
import { expect, it, vi } from "vite-plus/test";
import { installStudioRuntime, studioUrl } from "./HyperFramesRuntime.ts";

it("accepts only the ready foreground child for the requested Studio project", () => {
  const origin = "http://127.0.0.1:53782";
  const url = origin + "/#project/project";
  const expected = {
    pid: 42,
    mode: "foreground",
    state: "started",
    ready: true,
    host: "127.0.0.1",
    port: 53782,
    projectDir: "/studio/project",
    serverUrl: origin,
    studioUrl: url,
  };
  const parse = (overrides: Partial<typeof expected>) =>
    studioUrl(JSON.stringify({ result: { ...expected, ...overrides } }), 42, expected.projectDir);
  expect(parse({})).toEqual({ origin, url });
  for (const change of [
    { pid: 43 },
    { mode: "background" },
    { state: "reused" },
    { ready: false },
    { projectDir: "/other/project" },
    { host: "0.0.0.0" },
    { port: 0 },
    { port: 65536 },
    { serverUrl: origin + "/other" },
    { studioUrl: "https://example.org" },
  ])
    expect(() => parse(change)).toThrow();
});

it("upgrades an existing Studio once and keeps export tools available offline", async () => {
  await using root = await NodeFSP.mkdtempDisposable(NodePath.join(NodeOS.tmpdir(), "studio-"));
  const runtime = NodePath.join(root.path, "runtime", intelMac ? "0.10.42-x64" : "0.10.42");
  const dist = NodePath.join(runtime, "node_modules/hyperframes/dist");
  await NodeFSP.mkdir(dist, { recursive: true });
  await NodeFSP.writeFile(NodePath.join(dist, "cli.js"), "");
  const producer = NodePath.join(dist, "chunk-F76CP67F.js");
  await NodeFSP.writeFile(producer, "function createFileServer(options) {}");
  using unpack = vi
    .spyOn(buildTools, "unpackPinnedTool")
    .mockImplementation(async (stage, _, entries) => {
      await NodeFSP.writeFile(NodePath.join(stage, "archive"), "");
      for (const entry of entries) {
        const file = entry.startsWith("chrome-")
          ? NodePath.join(stage, entry, "chrome-headless-shell")
          : NodePath.join(stage, entry);
        await NodeFSP.mkdir(NodePath.dirname(file), { recursive: true });
        await NodeFSP.writeFile(file, "", { mode: 0o755 });
      }
    });
  const install = () => installStudioRuntime(root.path, new AbortController().signal, vi.fn());
  await install();
  expect(unpack).toHaveBeenCalledTimes(2);
  expect(await NodeFSP.readFile(producer, "utf8")).toContain("STUDIO_RENDER_PORT");
  unpack.mockRejectedValue(new Error("offline"));
  await install();
  expect(unpack).toHaveBeenCalledTimes(2);
});
