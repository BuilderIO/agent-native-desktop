// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-fetch, effecttsgo/global-timers -- Serves real HTTP responses from a local server.
import { editorSourceById, type EditorSourceSpec } from "@agent-native/shell/editorSources";
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodeHttp from "node:http";
import type * as NodeNet from "node:net";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { expect, it, onTestFinished } from "vite-plus/test";
import { createLiveSourceMods } from "./LiveSourceMods.ts";

const sha = (text: string) => NodeCrypto.hash("sha256", text);
const spec: EditorSourceSpec = editorSourceById("squoosh")!;
const basePatch = "base patch\n";
const patch = `diff --git a/src/client/live.ts b/src/client/live.ts
new file mode 100644
--- /dev/null
+++ b/src/client/live.ts
@@ -0,0 +1 @@
+export {};
`;
const live = new AbortController().signal;

async function store(change: { manifest?: object; listing?: object; source?: object } = {}) {
  const tmp = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "live-mods-"));
  const bundled = NodePath.join(tmp, "bundled");
  await NodeFSP.mkdir(NodePath.join(bundled, "shipped"), { recursive: true });
  await NodeFSP.writeFile(NodePath.join(bundled, "001-base.patch"), basePatch);
  const manifest = JSON.stringify({
    schemaVersion: 1,
    kind: "source",
    id: "squoosh-new",
    app: "squoosh",
    base: spec.revision,
    version: 1,
    title: "New mod",
    summary: "Does a new thing.",
    ...change.manifest,
  });
  const row = {
    id: "new-mod",
    app: "squoosh",
    title: "New mod",
    summary: "Does a new thing.",
    status: "source",
    source: {
      id: "squoosh-new",
      base: spec.revision,
      version: 1,
      manifest: sha(manifest),
      patch: sha(patch),
      ...change.source,
    },
    ...change.listing,
  };
  const index = {
    schemaVersion: 1,
    repository: "BuilderIO/agent-native",
    apps: [{ id: "squoosh", recipe: [{ file: "001-base.patch", digest: sha(basePatch) }] }],
    mods: [row],
  };
  const files = "/BuilderIO/agent-native/main/mods/squoosh/squoosh-new/";
  type Page = string | number | ((response: NodeHttp.ServerResponse) => void);
  const pages = new Map<string, Page>([
    [files + "mod.json", manifest],
    [files + "changes.patch", patch],
  ]);
  const requests: NodeHttp.IncomingMessage[] = [];
  const server = NodeHttp.createServer((request, response) => {
    requests.push(request);
    const page =
      pages.get(request.url!) ?? (request.url === "/mods/index.json" ? JSON.stringify(index) : 404);
    if (typeof page === "function") page(response);
    else if (typeof page === "number") response.writeHead(page).end();
    else response.end(page);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  onTestFinished(async () => {
    server.closeAllConnections();
    server.close();
    await NodeFSP.rm(tmp, { recursive: true, force: true });
  });
  const origin = "http://127.0.0.1:" + (server.address() as NodeNet.AddressInfo).port;
  const clock = { now: 1_000_000 };
  const open = () =>
    createLiveSourceMods(NodePath.join(tmp, "live"), {
      bundledDir: () => bundled,
      silenceMs: 300,
      now: () => clock.now,
      fetch: (url, init) => fetch(origin + new URL(String(url)).pathname, init),
    });
  return { open, index, row, pages, files, requests, clock, bundled };
}

it("lists a new mod without reading its files, then downloads it once on Get", async () => {
  const { open, requests, files } = await store();
  const mods = open();
  expect(await mods.list(spec)).toEqual([]);
  expect(await mods.refresh()).toBe(true);
  expect(await mods.refresh()).toBe(false);
  expect(await mods.list(spec)).toEqual([
    {
      id: "squoosh-new",
      sha256: sha(patch),
      name: "New mod",
      description: "Does a new thing.",
      offered: true,
      downloaded: false,
    },
  ]);
  expect(await mods.patch(spec, sha(patch))).toBeUndefined();
  expect(requests.map((r) => r.url)).toEqual(["/mods/index.json"]);
  expect(await mods.get(spec, sha(patch), live)).toBe(patch);
  expect(await mods.get(spec, sha(patch), live)).toBe(patch);
  expect(requests.map((r) => r.url)).toEqual([
    "/mods/index.json",
    files + "mod.json",
    files + "changes.patch",
  ]);
  for (const { headers } of requests) {
    expect(headers.cookie).toBeUndefined();
    expect(headers.authorization).toBeUndefined();
  }
  const [row] = await open().list(spec);
  expect(row).toMatchObject({ offered: true, downloaded: true });
  expect(await open().patch(spec, sha(patch))).toBe(patch);
});

it("keeps the last list offline, and keeps a downloaded mod after it is withdrawn", async () => {
  const { open, pages, index, clock } = await store();
  const mods = open();
  await mods.refresh();
  await mods.get(spec, sha(patch), live);
  clock.now += 120_000;
  pages.set("/mods/index.json", 503);
  await expect(mods.refresh()).rejects.toThrow("HTTP 503");
  expect(await open().list(spec)).toHaveLength(1);
  index.mods = [];
  pages.delete("/mods/index.json");
  expect(await mods.refresh()).toBe(true);
  expect(await mods.list(spec)).toMatchObject([{ offered: false, downloaded: true }]);
  expect(await mods.patch(spec, sha(patch))).toBe(patch);
  await expect(mods.get(spec, sha(patch), live)).rejects.toThrow("no longer available");
});

it.each([
  ["another source version", { source: { base: "0".repeat(40) } }],
  ["a mod this app already ships", { source: { id: "shipped" } }],
  ["a listing without a source package", { listing: { status: "desktop" } }],
  ["a path in the mod id", { source: { id: "../squoosh-new" } }],
  ["a malformed digest", { source: { patch: "abc" } }],
])("does not offer %s", async (_, change) => {
  const { open } = await store(change);
  const mods = open();
  await mods.refresh();
  expect(await mods.list(spec)).toEqual([]);
});

it("does not offer mods reviewed on other base patches", async () => {
  const { open, bundled } = await store();
  const mods = open();
  await mods.refresh();
  await NodeFSP.writeFile(NodePath.join(bundled, "001-base.patch"), "changed\n");
  expect(await mods.list(spec)).toEqual([]);
  await expect(mods.get(spec, sha(patch), live)).rejects.toThrow("no longer available");
});

it.each([
  ["changed bytes", (page: string) => page + "\n", "being updated"],
  ["a refusal", () => 403, "Could not download"],
  ["an oversized file", () => "x".repeat(2 * 1024 * 1024 + 1), "Could not download"],
  [
    "a download that goes silent",
    () => (response: NodeHttp.ServerResponse) => void response.write("diff"),
    "Could not download",
  ],
] as const)("stops on %s and saves nothing", async (_, page, message) => {
  const { open, pages, files, requests } = await store();
  const mods = open();
  await mods.refresh();
  pages.set(files + "changes.patch", page(patch));
  await expect(mods.get(spec, sha(patch), live)).rejects.toMatchObject({
    message: expect.stringContaining(message),
    failure: { kind: "network" },
  });
  expect(await mods.patch(spec, sha(patch))).toBeUndefined();
  expect(await mods.list(spec)).toMatchObject([{ downloaded: false }]);
  // One request per file. A refusal is never retried or routed around.
  expect(requests).toHaveLength(3);
});

it("finishes a slow download that keeps sending", async () => {
  const { open, pages, files } = await store();
  const mods = open();
  await mods.refresh();
  pages.set(files + "changes.patch", (response) => {
    const parts = patch.match(/[\s\S]{1,40}/g)!;
    const timer = setInterval(() => {
      const part = parts.shift();
      if (part) response.write(part);
      else {
        clearInterval(timer);
        response.end();
      }
    }, 120);
  });
  expect(await mods.get(spec, sha(patch), live)).toBe(patch);
});

it("shows the checked description before installing when the website's differs", async () => {
  const { open } = await store({ listing: { summary: "Website text." } });
  const mods = open();
  await mods.refresh();
  await expect(mods.get(spec, sha(patch), live)).rejects.toThrow("description changed");
  expect(await mods.list(spec)).toMatchObject([{ description: "Does a new thing." }]);
  expect(await mods.get(spec, sha(patch), live)).toBe(patch);
});

it("refuses a package that is not the listed mod", async () => {
  const { open } = await store({ manifest: { app: "excalidraw" } });
  const mods = open();
  await mods.refresh();
  await expect(mods.get(spec, sha(patch), live)).rejects.toThrow("does not fit");
  expect(await mods.patch(spec, sha(patch))).toBeUndefined();
});

it("refuses a tampered copy on this Mac", async () => {
  const { open, bundled } = await store();
  const mods = open();
  await mods.refresh();
  await mods.get(spec, sha(patch), live);
  const file = NodePath.join(bundled, "../live/squoosh", sha(patch), "changes.patch");
  await NodeFSP.writeFile(file, patch.replace("export {}", "alert(1)"));
  expect(await mods.patch(spec, sha(patch))).toBeUndefined();
  expect(await mods.get(spec, sha(patch), live)).toBe(patch);
});

it("stops when the Get is cancelled", async () => {
  const { open, pages, files } = await store();
  const mods = open();
  await mods.refresh();
  const stop = new AbortController();
  pages.set(files + "mod.json", () => stop.abort(new Error("cancelled")));
  await expect(mods.get(spec, sha(patch), stop.signal)).rejects.toThrow("cancelled");
});
