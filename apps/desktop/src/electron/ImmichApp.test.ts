// oxlint-disable effecttsgo/node-builtin-import -- Exercise the guest gateway over a private test socket.
// oxlint-disable effecttsgo/global-fetch -- Requests target only this test's loopback gateway.
import * as NodeFSP from "node:fs/promises";
import * as NodeHttp from "node:http";
import * as NodePath from "node:path";
import { expect, it, vi } from "vite-plus/test";
import { createImmichApp } from "./ImmichApp.ts";
import {
  immichCompose,
  missingImmichVolumes,
  retryDownload,
  startImmichRuntime,
} from "./ImmichRuntime.ts";
import { LOCAL_WEB_TOKEN_HEADER } from "./LocalWebGateway.ts";

vi.mock("./ImmichRuntime.ts", async (original) => ({
  ...(await original<typeof import("./ImmichRuntime.ts")>()),
  startImmichRuntime: vi.fn(),
}));

it("keeps Immich isolated, with no published ports, host media mounts or floating releases", () => {
  const id = "an-immich-" + "a".repeat(32);
  const config = immichCompose(id);
  expect(config.networks.default.internal).toBe(true);
  expect(config.services.server.environment.IMMICH_HOST).toBe("127.0.0.1");
  // Only the one-off model download leaves the private network, without the library.
  expect(
    Object.entries(config.services).filter(([, service]) => "networks" in service),
  ).toMatchObject([["models", { networks: ["download"], volumes: ["models:/cache"] }]]);
  for (const service of Object.values(config.services)) {
    expect(service).not.toHaveProperty("ports");
    expect(service.image).toMatch(/@sha256:[a-f0-9]{64}$/);
    for (const mount of service.volumes) {
      const name = mount.split(":")[0]!;
      expect(config.volumes[name]).toEqual({ external: true, name: id + "-" + name });
    }
  }
  expect(() => immichCompose("immich")).toThrow("Invalid Immich library");
});

it("can leave search out, so a library opens before its models have downloaded", () => {
  const config = immichCompose("an-immich-" + "a".repeat(32), false);
  expect(config.services).not.toHaveProperty("immich-machine-learning");
  expect(config.services.server.depends_on).not.toHaveProperty("immich-machine-learning");
  expect(JSON.parse(config.configs.settings.content).machineLearning).toEqual({ enabled: false });
});

it("refuses foreign volumes and never fills gaps in an initialized library", () => {
  const id = "an-immich-" + "a".repeat(32);
  const known = id + "-library:" + id;
  expect(missingImmichVolumes(id, known, false)).toEqual([
    id + "-database",
    id + "-queue",
    id + "-private",
  ]);
  expect(() => missingImmichVolumes(id, known, true)).toThrow("could not verify");
  expect(() => missingImmichVolumes(id, id + "-database:", false)).toThrow("could not verify");
  expect(() => missingImmichVolumes(id, id + "-database:another", false)).toThrow(
    "could not verify",
  );
});

it("retries a download that fails for a moment, then gives up or stops when cancelled", async () => {
  const controller = new AbortController();
  let calls = 0;
  const flaky = async () => {
    if (++calls < 3) throw new Error("not found");
    return "pulled";
  };
  expect(await retryDownload(flaky, controller.signal, 0)).toBe("pulled");
  calls = -10;
  await expect(retryDownload(flaky, controller.signal, 0)).rejects.toThrow("not found");
  expect(calls).toBe(-5);
  let full = 0;
  const noRoom = async () => {
    full++;
    throw new Error("Not enough free space for Immich. Free up disk space and try again.");
  };
  await expect(retryDownload(noRoom, controller.signal, 0)).rejects.toThrow("free space");
  expect(full).toBe(1);
  controller.abort(new Error("cancelled"));
  await expect(retryDownload(flaky, controller.signal, 0)).rejects.toThrow("cancelled");
});

it("preserves the library identity, guest storage and independent mod choices on removal", async () => {
  await using root = await NodeFSP.mkdtempDisposable("/tmp/immich-test-");
  const app = createImmichApp(root.path);
  const files = ["web/data", "library-id", "library-ready", "runtime/cache"];
  for (const file of files) {
    const path = NodePath.join(root.path, file);
    await NodeFSP.mkdir(NodePath.dirname(path), { recursive: true });
    await NodeFSP.writeFile(path, "fixture");
  }
  expect((await app.mods()).every((mod) => !mod.enabled)).toBe(true);
  await Promise.all([
    app.setMod("selection-focus", true),
    app.setMod("thumbnail-privacy", true),
    app.setMod("library-shortcuts", true),
  ]);
  await expect(app.setMod("../unknown", true)).rejects.toThrow("Unknown Immich mod");
  await app.setMod("selection-focus", false);
  await app.setMod("library-shortcuts", false);
  await app.remove();
  for (const file of files.slice(0, 3))
    expect(await NodeFSP.readFile(NodePath.join(root.path, file), "utf8")).toBe("fixture");
  await expect(NodeFSP.stat(NodePath.join(root.path, "runtime"))).rejects.toMatchObject({
    code: "ENOENT",
  });
  const reopened = createImmichApp(root.path);
  expect((await reopened.mods()).filter((mod) => mod.enabled).map((mod) => mod.id)).toEqual([
    "thumbnail-privacy",
  ]);
});

it("checks the exact server release before opening and never treats a launch as an Immich login", async () => {
  await using root = await NodeFSP.mkdtempDisposable("/tmp/immich-test-");
  const socket = NodePath.join(root.path, "server");
  let patch = 2;
  const stop = vi.fn(async () => {});
  vi.mocked(startImmichRuntime).mockResolvedValue({
    socket,
    stop,
    exited: new Promise<void>(() => {}),
  });
  const backend = NodeHttp.createServer((req, res) => {
    if (req.headers[LOCAL_WEB_TOKEN_HEADER] || req.headers.authorization || req.headers.cookie) {
      res.writeHead(400).end();
    } else if (req.url === "/api/server/version") {
      res.end(JSON.stringify({ major: 3, minor: 4, patch, prerelease: null }));
    } else if (req.url === "/") {
      res.writeHead(200, { "Content-Type": "text/html" }).end("<head></head>");
    } else {
      res.writeHead(401).end();
    }
  });
  await new Promise<void>((resolve, reject) => {
    backend.once("error", reject);
    backend.listen(socket, resolve);
  });
  try {
    const app = createImmichApp(root.path);
    const { signal } = new AbortController();
    await expect(app.start(signal)).rejects.toThrow("does not match");
    expect(stop).toHaveBeenCalledOnce();
    patch = 3;
    await app.setMod("library-shortcuts", true);
    for (const enabled of [true, false]) {
      await app.setMod("selection-focus", enabled);
      await app.setMod("rank-sharpness", enabled);
      await app.setMod("compare-details", enabled);
      const session = await app.start(signal);
      try {
        expect((await fetch(session.url)).status).toBe(403);
        const headers = { ...session.guest.headers, accept: "text/html" };
        expect((await fetch(session.origin + "/api/albums", { headers })).status).toBe(401);
        const html = await (await fetch(session.url, { headers })).text();
        expect(html.includes("/__local-web/rank-sharpness.js")).toBe(enabled);
        expect(html.includes("/__local-web/compare-details.js")).toBe(enabled);
        expect(html.includes("/__local-web/selection-focus.css")).toBe(enabled);
        expect(html).toContain("/__local-web/library-shortcuts.js");
        expect(html).toContain("/__local-web/immich-source.js");
        const css = await fetch(session.origin + "/__local-web/selection-focus.css", { headers });
        expect(css.status).toBe(enabled ? 200 : 404);
        await css.text();
      } finally {
        await session.stop();
      }
    }
    await app.setMod("library-shortcuts", false);
    const stock = await app.start(signal);
    try {
      const headers = { ...stock.guest.headers, accept: "text/html" };
      expect(await (await fetch(stock.url, { headers })).text()).toBe("<head></head>");
    } finally {
      await stock.stop();
    }
  } finally {
    backend.closeAllConnections();
    await new Promise<void>((resolve) => backend.close(() => resolve()));
  }
});
