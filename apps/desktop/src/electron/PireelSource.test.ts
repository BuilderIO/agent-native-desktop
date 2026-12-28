// oxlint-disable effecttsgo/node-builtin-import -- Verify a disposable editor directory on disk.
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { expect, it } from "vite-plus/test";
import {
  pireelExport,
  pireelNavigation,
  pireelOrigin,
  pireelRequest,
  servePireel,
} from "./PireelSource.ts";

it("keeps the video preview and exports in a single private editor origin", () => {
  expect(pireelNavigation(pireelOrigin + "/")).toBe(true);
  expect(pireelNavigation(pireelOrigin + "/local-assets/video.mp4")).toBe(false);
  expect(pireelExport("blob:" + pireelOrigin + "/clip", "film.mp4")).toBe(true);
  expect(pireelExport("blob:https://example.org/clip", "film.mp4")).toBe(false);
  expect(pireelExport("blob:" + pireelOrigin + "/clip", "app.html")).toBe(false);
  for (const url of [
    "https://example.org",
    "file:///tmp/movie",
    "https://name@pireel.invalid",
    "blob:https://other.invalid/video",
  ]) {
    expect(pireelRequest(new URL(url), "GET")).toBe(false);
  }
  expect(pireelRequest(new URL("/api/me/uploads/clip", pireelOrigin), "DELETE")).toBe(true);
  expect(pireelRequest(new URL("/index.html", pireelOrigin), "POST")).toBe(false);
});

it("requires verified editor bytes and keeps media responses inert", async () => {
  await using tmp = await NodeFSP.mkdtempDisposable(NodePath.join(NodeOS.tmpdir(), "pireel-tab-"));
  const path = NodePath.join(tmp.path, "index.html");
  await NodeFSP.writeFile(path, "editor");
  const dist = { dir: tmp.path, id: "local", preview: false };
  const media = async () => new Response("media");
  const edition = {
    ...dist,
    verifyAsset: (name: string, bytes: Uint8Array) =>
      name === "index.html" && new TextDecoder().decode(bytes) === "editor",
  };
  const request = new Request(pireelOrigin);
  expect((await servePireel(request, dist, media)).status).toBe(403);
  const html = await servePireel(request, edition, media);
  expect(html.headers.get("Permissions-Policy")).toContain("microphone=()");
  expect(html.headers.get("Permissions-Policy")).toContain("midi=()");
  expect(await html.text()).toBe("editor");
  expect(html.headers.get("Content-Security-Policy")).toContain("frame-src 'self'");
  const clip = await servePireel(
    new Request(pireelOrigin + "/local-assets/file.mp4"),
    edition,
    media,
  );
  expect(clip.headers.get("Content-Security-Policy")).toContain("default-src 'none'");
  expect(await clip.text()).toBe("media");
  await NodeFSP.writeFile(path, "changed");
  expect((await servePireel(request, edition, media)).status).toBe(404);
});
