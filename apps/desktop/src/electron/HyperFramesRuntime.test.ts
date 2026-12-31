// oxlint-disable effecttsgo/node-builtin-import -- Exercise the actual Studio upgrade in a disposable runtime.
import * as NodeFSP from "node:fs/promises";
import * as NodeHttp from "node:http";
import * as NodeVM from "node:vm";
import { prepareCompositions } from "./HyperFramesCompositions.ts";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as buildTools from "./T3BuildTools.ts";
import { exportEnvironment, installExportTools } from "./HyperFramesExport.ts";
import { intelMac } from "./MacToolReleases.ts";
import { expect, it, vi } from "vite-plus/test";
import { readAppTabStepMeta } from "./AppTab.ts";
import { installStudioRuntime, startStudio, studioUrl } from "./HyperFramesRuntime.ts";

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

async function existingStudio(base: string) {
  const runtime = NodePath.join(base, "runtime", intelMac ? "0.10.42-x64" : "0.10.42");
  const dist = NodePath.join(runtime, "node_modules/hyperframes/dist");
  await NodeFSP.mkdir(dist, { recursive: true });
  await NodeFSP.writeFile(NodePath.join(dist, "cli.js"), "");
  const producer = NodePath.join(dist, "chunk-F76CP67F.js");
  await NodeFSP.writeFile(
    producer,
    "function createFileServer(options) { return { url: `http://localhost:${boundPort}` }; }",
  );
  const api = NodePath.join(dist, "chunk-FPCDZXDO.js");
  const client = NodePath.join(dist, "studio/assets/index-BmNq0z15.js");
  await NodeFSP.mkdir(NodePath.dirname(client), { recursive: true });
  // The relevant 0.10.42 snippets, reduced to the list and its mutation error.
  await NodeFSP.writeFile(
    api,
    `function validateDependencyGraph(projectDir, targetAbs, sourceAbs) {
  const visited = /* @__PURE__ */ new Set();
}
const { files, compositions } = await listingOf(project.dir);`,
  );
  await NodeFSP.writeFile(
    client,
    `
    function list(t,n,r,i,a) {
      const u=ee(h=>h.thumbnailRevisions),d=ee(h=>h.previewBooted);
      return n.map(h=>({onAddToTimeline:a?()=>a(h):void 0}));
    }
    function card(l,E){return {draggable:!0,"aria-label":\`Open composition \${E}\`}}
    async function insert(r,e) {
      if(!r.ok)throw await eh(r,"Failed to add composition to timeline",{path:e.targetPath});
    }
  `,
  );
  return { runtime, producer, client };
}

it("omits root, active and cyclic insertions, and explains a stale insertion without raw JSON", async () => {
  await using root = await NodeFSP.mkdtempDisposable(NodePath.join(NodeOS.tmpdir(), "studio-"));
  const { runtime, client } = await existingStudio(root.path);
  const signal = new AbortController().signal;
  await prepareCompositions(runtime, signal);
  await prepareCompositions(runtime, signal);
  const source = await NodeFSP.readFile(client, "utf8");
  const add = vi.fn();
  const paths = ["index.html", "active.html", "ancestor.html", "scene.html"];
  const fixture = NodeVM.createContext({
    ee: () => undefined,
    f: {
      useEffect: () => {},
      useState: () => [
        { target: "active.html", paths: new Set(["index.html", "active.html", "scene.html"]) },
      ],
    },
    paths,
    add,
    response: Response.json(
      { error: "Composition insertion would create a cycle" },
      { status: 400 },
    ),
  });
  NodeVM.runInContext(source, fixture);
  NodeVM.runInContext(
    'for (const row of list("project",paths,"active.html","index.html",add)) row.onAddToTimeline?.()',
    fixture,
  );
  expect(add).toHaveBeenCalledExactlyOnceWith("scene.html");
  await expect(NodeVM.runInContext("insert(response,{})", fixture)).rejects.toThrow(
    "Choose another composition.",
  );
});

async function seedTools(runtime: string) {
  const tools = exportEnvironment(runtime);
  for (const file of [
    tools.HYPERFRAMES_BROWSER_PATH,
    tools.HYPERFRAMES_FFMPEG_PATH,
    tools.HYPERFRAMES_FFPROBE_PATH,
  ]) {
    await NodeFSP.mkdir(NodePath.dirname(file), { recursive: true });
    await NodeFSP.writeFile(file, "tool", { mode: 0o755 });
  }
}

it.runIf(HostProcess.Platform.defaultValue() === "darwin")(
  "repairs a partial export bundle before exposing Studio and lets Capture reach its editor",
  async () => {
    await using root = await NodeFSP.mkdtempDisposable(NodePath.join(NodeOS.tmpdir(), "studio-"));
    const base = await NodeFSP.realpath(root.path);
    const { runtime } = await existingStudio(base);
    const tools = exportEnvironment(runtime);
    await seedTools(runtime);
    await NodeFSP.unlink(tools.HYPERFRAMES_FFMPEG_PATH);
    const project = NodePath.join(base, "project");
    await NodeFSP.mkdir(project);
    await NodeFSP.writeFile(NodePath.join(project, "index.html"), "");
    await NodeFSP.mkdir(NodePath.join(runtime, "bin"));
    await NodeFSP.symlink("/bin/sh", NodePath.join(runtime, "bin/node"));
    await NodeFSP.writeFile(
      NodePath.join(runtime, "node_modules/hyperframes/dist/cli.js"),
      `
      test -x "$HYPERFRAMES_FFMPEG_PATH" && test -x "$HYPERFRAMES_FFPROBE_PATH" && test -x "$HYPERFRAMES_BROWSER_PATH" || exit 1
      port=\${3#--port=}
      printf '{"result":{"pid":%s,"mode":"foreground","state":"started","ready":true,"host":"127.0.0.1","port":%s,"projectDir":"%s","serverUrl":"http://127.0.0.1:%s","studioUrl":"http://127.0.0.1:%s/#project/project"}}\n' "$$" "$port" "$2" "$port" "$port"
      /usr/bin/curl -fsS --retry 3 --retry-connrefused --retry-delay 1 "http://127.0.0.1:$port/" > "$HOME/preview"
      exec /bin/sleep 30
      `,
    );
    const listener = NodeHttp.createServer((_, response) => response.end("frame"));
    await using local = listener;
    using projects = vi.spyOn(globalThis, "fetch").mockImplementation(async (url) => {
      await new Promise<void>((resolve, reject) => {
        local.once("error", reject);
        local.listen(Number(new URL(String(url)).port), "127.0.0.1", resolve);
      });
      return Response.json({ projects: [{ id: "project", dir: project }] });
    });
    const started = Promise.withResolvers<void>();
    const finish = Promise.withResolvers<void>();
    using unpack = vi
      .spyOn(buildTools, "unpackPinnedTool")
      .mockImplementation(async (stage, _, entries) => {
        started.resolve();
        await finish.promise;
        await unpackFixture(stage, entries);
      });
    const opening = startStudio(base, AbortSignal.timeout(8000));
    await Promise.race([started.promise, opening]);
    expect(projects).not.toHaveBeenCalled();
    const other = new AbortController();
    const joined = installExportTools(runtime, other.signal);
    other.abort();
    await expect(joined).rejects.toBe(other.signal.reason);
    finish.resolve();
    const server = await opening;
    try {
      expect(unpack).toHaveBeenCalledTimes(2);
      await vi.waitFor(
        async () =>
          expect(await NodeFSP.readFile(NodePath.join(base, "profile/preview"), "utf8")).toBe(
            "frame",
          ),
        { timeout: 4000 },
      );
    } finally {
      await server.stop();
    }
  },
);

async function unpackFixture(stage: string, entries: readonly string[]) {
  await NodeFSP.writeFile(NodePath.join(stage, "archive"), "");
  for (const entry of entries) {
    const file = entry.startsWith("chrome-")
      ? NodePath.join(stage, entry, "chrome-headless-shell")
      : NodePath.join(stage, entry);
    await NodeFSP.mkdir(NodePath.dirname(file), { recursive: true });
    await NodeFSP.writeFile(file, "tool", { mode: 0o755 });
  }
}

it("upgrades an existing Studio once and keeps export tools available offline", async () => {
  await using root = await NodeFSP.mkdtempDisposable(NodePath.join(NodeOS.tmpdir(), "studio-"));
  const { runtime, producer } = await existingStudio(root.path);
  const stale = NodePath.join(runtime, "export-150.0.1.0-8.1.3-2");
  const busy = NodePath.join(runtime, "export-151.0.1.0-8.1.3-2");
  await NodeFSP.mkdir(stale);
  await NodeFSP.mkdir(busy);
  await NodeFSP.writeFile(NodePath.join(busy, ".studio-" + process.pid), "");
  using unpack = vi
    .spyOn(buildTools, "unpackPinnedTool")
    .mockImplementation((stage, _, entries) => unpackFixture(stage, entries));
  const install = () => installStudioRuntime(root.path, new AbortController().signal, vi.fn());
  unpack.mockRejectedValueOnce(new Error("offline"));
  await expect(install()).rejects.toThrow("offline");
  expect(await NodeFSP.readdir(runtime)).toContain(NodePath.basename(stale));
  unpack.mockClear();
  await Promise.all([install(), install()]);
  expect(unpack).toHaveBeenCalledTimes(2);
  const source = await NodeFSP.readFile(producer, "utf8");
  expect(source).toContain("STUDIO_RENDER_PORT");
  expect(source).toContain("http://127.0.0.1:");
  expect(await NodeFSP.readdir(runtime)).toContain(NodePath.basename(busy));
  await expect(NodeFSP.stat(stale)).rejects.toMatchObject({ code: "ENOENT" });
  const tools = exportEnvironment(runtime);
  await NodeFSP.chmod(tools.HYPERFRAMES_BROWSER_PATH, 0o644);
  await install();
  await NodeFSP.access(tools.HYPERFRAMES_BROWSER_PATH, NodeFSP.constants.X_OK);
  await NodeFSP.unlink(tools.HYPERFRAMES_FFPROBE_PATH);
  await install();
  await NodeFSP.access(tools.HYPERFRAMES_FFPROBE_PATH, NodeFSP.constants.X_OK);
  expect(unpack).toHaveBeenCalledTimes(6);
  unpack.mockRejectedValue(new Error("offline"));
  await install();
  expect(unpack).toHaveBeenCalledTimes(6);
});

it("keeps repeated renders on the bound IPv4 address when upgrading a single-port producer", async () => {
  await using root = await NodeFSP.mkdtempDisposable(NodePath.join(NodeOS.tmpdir(), "studio-"));
  const { runtime, producer } = await existingStudio(root.path);
  await seedTools(runtime);
  const source = await NodeFSP.readFile(producer, "utf8");
  await NodeFSP.writeFile(
    producer,
    source.replace(
      "options) {",
      "options) {\n  options = { ...options, port: Number(process.env.STUDIO_RENDER_PORT) };",
    ),
  );
  for (const _ of [1, 2])
    await installStudioRuntime(root.path, new AbortController().signal, vi.fn());
  const pinned = await NodeFSP.readFile(producer, "utf8");
  expect(pinned.match(/STUDIO_RENDER_PORT/g)).toHaveLength(1);
  expect(pinned).toContain("http://127.0.0.1:");
  expect(pinned).not.toContain("localhost:");
});

it.runIf(HostProcess.Platform.defaultValue() === "darwin")(
  "tags the failing step and captures bounded sandbox stderr when Studio stops before opening",
  async () => {
    await using root = await NodeFSP.mkdtempDisposable(NodePath.join(NodeOS.tmpdir(), "studio-"));
    const base = await NodeFSP.realpath(root.path);
    const { runtime, producer } = await existingStudio(base);
    await seedTools(runtime);

    // Render server step failure is tagged cleanly while keeping its message.
    await NodeFSP.writeFile(producer, "unexpected producer");
    let renderFailure: unknown;
    try {
      await installStudioRuntime(base, new AbortController().signal, vi.fn());
    } catch (error) {
      renderFailure = error;
    }
    expect(renderFailure).toBeInstanceOf(Error);
    expect((renderFailure as Error).message).toBe("Unexpected Studio render server.");
    expect(readAppTabStepMeta(renderFailure)?.step).toBe("render server");

    // Restore valid producer and make the sandboxed child write stderr and exit immediately.
    await NodeFSP.writeFile(
      producer,
      "function createFileServer(options) { return { url: `http://localhost:${boundPort}` }; }",
    );
    const project = NodePath.join(base, "project");
    await NodeFSP.mkdir(project);
    await NodeFSP.writeFile(NodePath.join(project, "index.html"), "");
    await NodeFSP.mkdir(NodePath.join(runtime, "bin"));
    await NodeFSP.symlink("/bin/sh", NodePath.join(runtime, "bin/node"));
    await NodeFSP.writeFile(
      NodePath.join(runtime, "node_modules/hyperframes/dist/cli.js"),
      `
      printf 'studio-boom %s\\n' "$(printf 'z%.0s' $(seq 1 3000))" >&2
      exit 1
      `,
    );
    let startFailure: unknown;
    try {
      await startStudio(base, new AbortController().signal);
    } catch (error) {
      startFailure = error;
    }
    expect(startFailure).toBeInstanceOf(Error);
    expect((startFailure as Error).message).toBe("Studio stopped before opening.");
    const meta = readAppTabStepMeta(startFailure);
    expect(meta?.step).toBe("start");
    expect(meta?.stderr).toContain("studio-boom");
    expect(meta?.stderr?.endsWith("…")).toBe(true);
    expect(meta?.stderr?.length).toBeLessThanOrEqual(2050);
  },
);
