// oxlint-disable effecttsgo/node-builtin-import -- Exercise the actual Studio upgrade in a disposable runtime.
import * as NodeFSP from "node:fs/promises";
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
  return { runtime, producer };
}

it
  .runIf(HostProcess.Platform.defaultValue() === "darwin")
  .each(["slow download", "failed patch", "failed marker"])(
  "opens Studio with a %s",
  async (scenario) => {
    await using root = await NodeFSP.mkdtempDisposable(NodePath.join(NodeOS.tmpdir(), "studio-"));
    const base = await NodeFSP.realpath(root.path);
    const { runtime, producer } = await existingStudio(base);
    const tools = exportEnvironment(runtime);
    const destination = NodePath.dirname(tools.HYPERFRAMES_FFMPEG_PATH);
    if (scenario !== "slow download") await NodeFSP.mkdir(destination);
    if (scenario === "failed marker")
      await NodeFSP.mkdir(NodePath.join(destination, ".studio-" + process.pid));
    if (scenario === "failed patch") {
      await NodeFSP.writeFile(producer, "unexpected producer");
      await expect(
        installStudioRuntime(base, new AbortController().signal, vi.fn()),
      ).rejects.toThrow("Unexpected Studio render server.");
    }
    const project = NodePath.join(base, "project");
    await NodeFSP.mkdir(project);
    await NodeFSP.writeFile(NodePath.join(project, "index.html"), "");
    await NodeFSP.mkdir(NodePath.join(runtime, "bin"));
    await NodeFSP.symlink("/bin/sh", NodePath.join(runtime, "bin/node"));
    await NodeFSP.writeFile(
      NodePath.join(runtime, "node_modules/hyperframes/dist/cli.js"),
      `
    printf '%s' "$HYPERFRAMES_BROWSER_PATH" > "$HOME/browser"
    printf '{"result":{"pid":%s,"mode":"foreground","state":"started","ready":true,"host":"127.0.0.1","port":53782,"projectDir":"%s","serverUrl":"http://127.0.0.1:53782","studioUrl":"http://127.0.0.1:53782/#project/project"}}\\n' "$$" "$2"
    exec /bin/sleep 30
  `,
    );
    using projects = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(Response.json({ projects: [{ id: "project", dir: project }] }));
    const started = Promise.withResolvers<AbortSignal>();
    const controller = new AbortController();
    using unpack = vi
      .spyOn(buildTools, "unpackPinnedTool")
      .mockImplementation(async (_, __, ___, signal) => {
        if (!projects.mock.calls.length) controller.abort();
        started.resolve(signal);
        signal.throwIfAborted();
        await new Promise<void>((_, reject) =>
          signal.addEventListener("abort", () => reject(signal.reason)),
        );
      });
    const server = await startStudio(base, controller.signal);
    try {
      expect(await NodeFSP.readFile(NodePath.join(base, "profile/browser"), "utf8")).toBe(
        scenario === "failed patch" ? "" : tools.HYPERFRAMES_BROWSER_PATH,
      );
      if (scenario === "slow download") {
        const download = await started.promise;
        const other = new AbortController();
        const joined = installExportTools(runtime, other.signal);
        other.abort();
        await expect(joined).rejects.toBe(other.signal.reason);
        expect(download.aborted).toBe(false);
        expect(await NodeFSP.readFile(producer, "utf8")).toContain("http://127.0.0.1:");
      }
    } finally {
      await server.stop();
    }
    if (scenario === "slow download") expect((await started.promise).aborted).toBe(true);
    expect(unpack).toHaveBeenCalledTimes(scenario === "slow download" ? 1 : 0);
    expect(projects).toHaveBeenCalledOnce();
  },
);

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
  unpack.mockRejectedValue(new Error("offline"));
  await install();
  expect(unpack).toHaveBeenCalledTimes(2);
});

it("keeps repeated renders on the bound IPv4 address when upgrading a single-port producer", async () => {
  await using root = await NodeFSP.mkdtempDisposable(NodePath.join(NodeOS.tmpdir(), "studio-"));
  const { runtime, producer } = await existingStudio(root.path);
  await NodeFSP.mkdir(NodePath.dirname(exportEnvironment(runtime).HYPERFRAMES_FFMPEG_PATH));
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
    await NodeFSP.mkdir(NodePath.dirname(exportEnvironment(runtime).HYPERFRAMES_FFMPEG_PATH));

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
