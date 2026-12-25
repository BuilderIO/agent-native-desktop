// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-fetch, effecttsgo/global-timers -- Serves real HTTP responses from a local server.
import { editorSourceById, type EditorSourceSpec } from "@agent-native/shell/editorSources";
import { packageForPatch } from "@agent-native/shell/sourcePackages";
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodeHttp from "node:http";
import type * as NodeNet from "node:net";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { expect, it, onTestFinished } from "vite-plus/test";
import { createLiveSourceMods, sourceModRows, type LiveMod } from "./LiveSourceMods.ts";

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
      version: 1,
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

it("reports a change when only the app's base recipe makes a mod available or unavailable", async () => {
  const { open, index, clock } = await store();
  const mods = open();
  await mods.refresh();
  const { recipe } = index.apps[0]!;
  index.apps[0]!.recipe = [{ file: "001-base.patch", digest: sha("another base") }];
  clock.now += 120_000;
  expect(await mods.refresh()).toBe(true);
  expect(await mods.list(spec)).toEqual([]);
  index.apps[0]!.recipe = recipe;
  clock.now += 120_000;
  expect(await mods.refresh()).toBe(true);
  expect(await mods.list(spec)).toHaveLength(1);
  clock.now += 120_000;
  expect(await mods.refresh()).toBe(false);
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

it.each(
  ["mod.json", "changes.patch"].flatMap((file) =>
    [401, 403, 429].map((status) => [status, file] as const),
  ),
)("stops at a %s for %s without a second request", async (status, file) => {
  const { open, pages, files, requests } = await store();
  const mods = open();
  await mods.refresh();
  pages.set(files + file, status);
  await expect(mods.get(spec, sha(patch), live)).rejects.toMatchObject({
    failure: { kind: "network" },
  });
  const expected =
    file === "mod.json" ? [files + "mod.json"] : [files + "mod.json", files + "changes.patch"];
  expect(requests.map((r) => r.url)).toEqual(["/mods/index.json", ...expected]);
  expect(await mods.patch(spec, sha(patch))).toBeUndefined();
});

it.each([401, 403, 429])("stops at a %s for the index without a second request", async (status) => {
  const { open, pages, requests } = await store();
  pages.set("/mods/index.json", status);
  await expect(open().refresh()).rejects.toThrow("HTTP " + status);
  expect(requests).toHaveLength(1);
});

const liveRow = (version: number, change: Partial<LiveMod> = {}): LiveMod => ({
  id: "mod",
  version,
  sha256: "live-" + version,
  name: "Mod",
  description: "",
  offered: false,
  downloaded: true,
  ...change,
});
const shippedRow = (version: number) => ({
  sha256: "shipped-" + version,
  name: "Mod",
  description: "",
  mod: { id: "mod", version },
});
/** Reads rows the way an edition would when it contains these exact versions. */
const holding =
  (...contents: string[]) =>
  async (sha256: string, _listed: boolean, earlier: readonly string[]) => ({
    installed: contents.includes(sha256) || earlier.some((row) => contents.includes(row)),
    drift: false,
  });
const cards = (rows: Awaited<ReturnType<typeof sourceModRows>>) =>
  rows.map(({ patch, entry, removeToUpdate }) => [patch.sha256, entry.installed, removeToUpdate]);

it("says on a downloaded mod's card to remove it when the Store offers a newer version", async () => {
  const next = liveRow(2, { offered: true, downloaded: false });
  expect(cards(await sourceModRows([], [next, liveRow(1)], holding("live-1")))).toEqual([
    ["live-1", true, true],
  ]);
  // After removal only the new version is offered.
  expect(cards(await sourceModRows([], [next, liveRow(1)], holding()))).toEqual([
    ["live-2", false, false],
  ]);
  // Once it is installed, the old one has no card, even when the new one contains it.
  const both = [liveRow(1), liveRow(2, { offered: true })];
  expect(cards(await sourceModRows([], both, holding("live-1", "live-2")))).toEqual([
    ["live-2", true, false],
  ]);
  // A withdrawn mod stays installed and has nothing newer to offer.
  expect(cards(await sourceModRows([], [liveRow(1)], holding("live-1")))).toEqual([
    ["live-1", true, false],
  ]);
});

it("keeps a removed version for Undo alone, on the new version's card or its own", async () => {
  const next = liveRow(2, { offered: true, downloaded: false });
  const undo = ["app:live-1"];
  const read = async () => ({ installed: false, drift: false, undo });
  const kept = (rows: Awaited<ReturnType<typeof sourceModRows>>) =>
    rows.map(({ patch, undoCard }) => [patch.sha256, undoCard]);
  expect(kept(await sourceModRows([], [liveRow(1), next], read))).toEqual([
    ["live-1", "live-2"],
    ["live-2", undefined],
  ]);
  expect(kept(await sourceModRows([], [liveRow(1)], read))).toEqual([["live-1", "live-1"]]);
  // Still offered, or nothing left to undo.
  expect(kept(await sourceModRows([], [liveRow(1, { offered: true })], read))).toEqual([
    ["live-1", undefined],
  ]);
  undo.length = 0;
  expect(await sourceModRows([], [liveRow(1)], read)).toEqual([]);
});

it("does not ask to remove a mod for a version that needs an app update first", async () => {
  const read = async (sha256: string) => ({ installed: sha256 === "live-1", drift: true });
  const next = liveRow(2, { offered: true, downloaded: false });
  expect(cards(await sourceModRows([], [liveRow(1), next], read))).toEqual([
    ["live-1", true, false],
  ]);
});

it.each([
  ["photocraft-smooth-brush", "93ffccfe304d4324114606ba76caa954d308a8e8d992e8b56a2bc2c4173059fb"],
  ["photocraft-keep-the-warp", "e0e849e365e67882613b121b72f3b0d67779252ea57936e66f7f3c3ac6998440"],
] as const)("keeps one installed card when Desktop first bundles %s", async (id, sha256) => {
  const photo = editorSourceById("photocraft")!;
  const shipped = (photo.additionalReviewedPatches ?? []).flatMap((patch) => {
    const mod = packageForPatch(photo.id, patch.sha256)?.manifest;
    return mod?.id === id ? [{ ...patch, mod }] : [];
  });
  const downloaded = liveRow(1, { id, sha256 });
  const rows = await sourceModRows(shipped, [downloaded], holding(sha256));
  expect(rows).toHaveLength(1);
  expect(rows[0]).toMatchObject({
    isLive: false,
    entry: { installed: true },
    removeToUpdate: false,
  });
});

it("shows a downloaded mod once after Desktop ships it, and never offers an older version", async () => {
  const old = [liveRow(2), liveRow(1)];
  expect(cards(await sourceModRows([shippedRow(3)], old, holding("live-1")))).toEqual([
    ["shipped-3", true, false],
  ]);
  // The same version in other bytes also moves to the shipped one.
  expect(cards(await sourceModRows([shippedRow(1)], [liveRow(1)], holding("live-1")))).toEqual([
    ["shipped-1", true, false],
  ]);
  const asked: (readonly string[])[] = [];
  const read = holding("live-2");
  const rows = await sourceModRows([shippedRow(1)], old, (sha256, listed, earlier) => {
    if (sha256.startsWith("shipped")) asked.push(earlier);
    return read(sha256, listed, earlier);
  });
  expect(cards(rows)).toEqual([["live-2", true, false]]);
  expect(asked).toEqual([["live-1"]]);
});
