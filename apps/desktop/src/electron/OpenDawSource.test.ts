// oxlint-disable effecttsgo/node-builtin-import -- Serve fixture files through the same verified asset reader as Electron.
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { expect, it } from "vite-plus/test";
import {
  openDawExport,
  openDawNavigation,
  openDawOrigin,
  openDawRequest,
  serveOpenDaw,
} from "./OpenDawSource.ts";

it("isolates Studio and its worklets and serves only verified edition bytes", async () => {
  await using tmp = await NodeFSP.mkdtempDisposable(NodePath.join(NodeOS.tmpdir(), "opendaw-"));
  const dist = { dir: tmp.path, id: "edition-1", preview: false };
  const files = new Map([
    ["index.html", "<title>Studio</title>"],
    ["wasm-processor.id.js", "registerProcessor()"],
    ["engine.wasm", "engine"],
  ]);
  for (const [name, text] of files) await NodeFSP.writeFile(NodePath.join(tmp.path, name), text);
  const edition = {
    ...dist,
    unmodified: true,
    verifyAsset: (name: string, bytes: Uint8Array) =>
      files.get(name) === new TextDecoder().decode(bytes),
  };
  const serve = (path: string, method = "GET") =>
    serveOpenDaw(new Request(openDawOrigin + path, { method }), edition);
  for (const [path, type] of [
    ["/", "text/html"],
    ["/wasm-processor.id.js", "javascript"],
    ["/engine.wasm?v=1", "application/wasm"],
  ] as const) {
    const { status, headers } = await serve(path);
    expect(status).toBe(200);
    expect(headers.get("Content-Type")).toContain(type);
    expect(headers.get("Cross-Origin-Opener-Policy")).toBe("same-origin");
    expect(headers.get("Cross-Origin-Embedder-Policy")).toBe("require-corp");
    expect(headers.get("Cross-Origin-Resource-Policy")).toBe("same-origin");
    expect(headers.get("Permissions-Policy")).toContain("cross-origin-isolated=(self)");
    expect(headers.get("Permissions-Policy")).toContain("microphone=(self)");
    expect(headers.get("Permissions-Policy")).toContain("midi=()");
    expect(headers.get("Permissions-Policy")).toContain("camera=()");
    expect(headers.get("Permissions-Policy")).toContain("display-capture=()");
    expect(headers.get("Content-Security-Policy")).toContain("'wasm-unsafe-eval'");
    expect(headers.get("Content-Security-Policy")).not.toContain("https:");
    expect(headers.get("Cache-Control")).toBe("no-store");
  }
  for (const changes of [{ preview: true }, { unmodified: false }]) {
    const response = await serveOpenDaw(new Request(openDawOrigin), { ...edition, ...changes });
    expect(response.headers.get("Permissions-Policy")).toContain("microphone=()");
    expect(response.headers.get("Permissions-Policy")).toContain("midi=()");
  }
  const reload = new Request(openDawOrigin + "/create", { headers: { accept: "text/html" } });
  expect(await (await serveOpenDaw(reload, edition)).text()).toBe(files.get("index.html"));
  expect((await serve("/engine.wasm", "HEAD")).body).toBeNull();
  expect((await serve("/", "POST")).status).toBe(403);
  expect((await serve("/%FF")).status).toBe(400);
  expect((await serve("/missing.js")).status).toBe(404);
  expect((await serveOpenDaw(new Request(openDawOrigin), dist)).status).toBe(403);
  const external = new Request("https://assets.opendaw.studio/");
  expect((await serveOpenDaw(external, edition)).status).toBe(403);
  await NodeFSP.writeFile(NodePath.join(tmp.path, "engine.wasm"), "changed");
  expect((await serve("/engine.wasm")).status).toBe(404);
});

it("keeps remote samples and other origins out of Studio and limits downloads to local exports", () => {
  for (const url of [
    "https://assets.opendaw.studio/sample.wav",
    "https://opendaw.invalid.example/",
    "https://other@opendaw.invalid/",
    "http://127.0.0.1:12345/",
    "blob:https://example.org/id",
    "file:///tmp/sample.wav",
    "wss://opendaw.invalid/",
  ]) {
    expect(openDawRequest(new URL(url), "GET")).toBe(false);
    expect(openDawNavigation(url)).toBe(false);
    expect(openDawExport(url, "song.wav")).toBe(false);
  }
  const blob = "blob:" + openDawOrigin + "/id";
  expect(openDawNavigation(openDawOrigin + "/create")).toBe(true);
  expect(openDawRequest(new URL(blob), "GET")).toBe(true);
  expect(openDawNavigation(blob)).toBe(false);
  expect(openDawNavigation("data:text/html,hello")).toBe(false);
  expect(openDawExport(blob, "song.od")).toBe(true);
  expect(openDawExport(blob, "song.odb")).toBe(true);
  expect(openDawExport(blob, "download.dawproject")).toBe(true);
  expect(openDawExport(blob, "mix.wav")).toBe(true);
  expect(openDawExport(blob, "mix.wav.command")).toBe(false);
});
