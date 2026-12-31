// oxlint-disable effecttsgo/node-builtin-import -- Exercise real zip extraction and atomic activation in a temporary profile.
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeZlib from "node:zlib";
import { editorSourceById, sourceFirstApps } from "@agent-native/shell/editorSources";
import { expect, it, vi } from "vite-plus/test";
import { checkBundledPlugins } from "./SuperProductivityAssets.ts";
import {
  createStockDownloads,
  legacyStock,
  type LegacyStockSpec,
  stockManifestName,
} from "./EditorStock.ts";

type Entry = { readonly data: string; readonly mode?: number };

function zip(files: Record<string, string | Entry>) {
  const records: Buffer[] = [];
  const directory: Buffer[] = [];
  let offset = 0;
  for (const [path, value] of Object.entries(files)) {
    const entry = typeof value === "string" ? { data: value } : value;
    const name = Buffer.from(path);
    const data = Buffer.from(entry.data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50);
    local.writeUInt16LE(20, 4);
    local.writeUInt32LE(NodeZlib.crc32(data), 14);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(name.length, 26);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50);
    central.writeUInt16LE(0x0314, 4);
    local.copy(central, 6, 4);
    central.writeUInt32LE(((entry.mode ?? 0o100644) << 16) >>> 0, 38);
    central.writeUInt32LE(offset, 42);
    records.push(local, name, data);
    directory.push(central, name);
    offset += local.length + name.length + data.length;
  }
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50);
  end.writeUInt16LE(directory.length / 2, 8);
  end.writeUInt16LE(directory.length / 2, 10);
  end.writeUInt32LE(Buffer.concat(directory).length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...records, ...directory, end]);
}

const base = editorSourceById("squoosh")!;
const sha = (data: string | Buffer) => NodeCrypto.hash("sha256", data);

function release(files: Record<string, string>, extra: Record<string, string | Entry> = {}) {
  const manifest = {
    version: base.version,
    revision: base.revision,
    files: Object.fromEntries(Object.entries(files).map(([name, text]) => [name, sha(text)])),
  };
  return zip({ ...files, [stockManifestName]: JSON.stringify(manifest), ...extra });
}

function pinned(archive: Buffer, size = archive.length): LegacyStockSpec {
  return {
    ...base,
    stock: { url: "https://example.invalid/squoosh.zip", size, sha256: sha(archive) },
  };
}

function server(...archives: Buffer[]) {
  return vi.fn(async (_url: string, _init: RequestInit) => {
    const body = archives.shift();
    if (!body) return new Response(null, { status: 503 });
    return new Response(new Uint8Array(body), {
      headers: { "content-length": String(body.length) },
    });
  });
}

const profile = () => NodeFSP.mkdtempDisposable(NodePath.join(NodeOS.tmpdir(), "editor-stock-"));
const v1 = { "index.html": "<p>v1</p>", "assets/app.js": "one()" };

it("rejects stock that omitted a discovered plugin or its generated interface before hashing", async () => {
  await using root = await profile();
  const source = NodePath.join(root.path, "src");
  const catalog = NodePath.join(source, "app/plugins");
  const dir = NodePath.join(root.path, "stock");
  await NodeFSP.mkdir(catalog, { recursive: true });
  for (const [file, plugin] of [
    ["bundled-plugins.const.ts", "one"],
    ["plugin.service.ts", "two"],
  ] as const) {
    const path = "assets/bundled-plugins/" + plugin;
    await NodeFSP.writeFile(NodePath.join(catalog, file), `['${path}']`);
    await NodeFSP.mkdir(NodePath.join(source, path), { recursive: true });
    await NodeFSP.writeFile(NodePath.join(source, path, "index.html"), "ui");
    await NodeFSP.mkdir(NodePath.join(dir, path), { recursive: true });
    for (const name of ["manifest.json", "plugin.js", "index.html"]) {
      await NodeFSP.writeFile(NodePath.join(dir, path, name), "data");
    }
  }
  const installed = { dir, verifyAsset: () => true };
  expect(checkBundledPlugins(root.path, installed)).toHaveLength(2);
  for (const file of ["two/plugin.js", "one/index.html"]) {
    const path = NodePath.join(dir, "assets/bundled-plugins", file);
    await NodeFSP.rm(path);
    expect(() => checkBundledPlugins(root.path, installed)).toThrow(file);
    await NodeFSP.writeFile(path, "data");
  }
});

it("activates a verified download once and serves only files that match stock.json", async () => {
  await using root = await profile();
  const archive = release(v1);
  const fetchStock = server(archive, archive);
  const downloads = createStockDownloads(root.path, fetchStock);
  const spec = pinned(archive);
  expect(downloads.resolve(spec)).toBeUndefined();
  const [first, second] = await Promise.all([downloads.ensure(spec), downloads.ensure(spec)]);
  expect(fetchStock).toHaveBeenCalledOnce();
  expect(fetchStock.mock.calls[0]![1]).toMatchObject({ credentials: "omit" });
  expect(second).toBe(first);
  const stock = downloads.resolve(spec)!;
  expect(stock.dir).toBe(NodePath.join(root.path, "squoosh", spec.stock!.sha256));
  expect(stock.verifyAsset("assets/app.js", Buffer.from("one()"))).toBe(true);
  expect(stock.verifyAsset("assets/app.js", Buffer.from("two()"))).toBe(false);
  expect(
    stock.verifyAsset(
      stockManifestName,
      NodeFS.readFileSync(NodePath.join(stock.dir, stockManifestName)),
    ),
  ).toBe(false);
  await downloads.ensure(spec);
  expect(fetchStock).toHaveBeenCalledOnce();
  // Another release's pin never serves this copy.
  expect(downloads.resolve({ ...spec, version: "0.0.0" })).toBeUndefined();
  await downloads.remove(spec);
  expect(downloads.resolve(spec)).toBeUndefined();
  expect(NodeFS.existsSync(stock.dir)).toBe(false);
  await downloads.ensure(spec);
  expect(fetchStock).toHaveBeenCalledTimes(2);
});

it.each([
  ["a wrong size", (archive: Buffer) => [pinned(archive, archive.length - 1), archive] as const],
  [
    "a wrong digest",
    (archive: Buffer) =>
      [pinned(Buffer.concat([archive, Buffer.from("x")]), archive.length), archive] as const,
  ],
  [
    "a path outside the build",
    () => {
      const bad = release(v1, { "../escape.js": "bad()" });
      return [pinned(bad), bad] as const;
    },
  ],
  [
    "a symbolic link",
    () => {
      const bad = release(v1, { "assets/link.js": { data: "/etc/hosts", mode: 0o120777 } });
      return [pinned(bad), bad] as const;
    },
  ],
  [
    "a file stock.json does not list",
    () => {
      const bad = release(v1, { "assets/extra.js": "extra()" });
      return [pinned(bad), bad] as const;
    },
  ],
  [
    "a changed file",
    () => {
      const good = release(v1);
      const bad = Buffer.from(good.toString("latin1").replace("one()", "own()"), "latin1");
      return [pinned(bad), bad] as const;
    },
  ],
  [
    "another release's build",
    () => {
      const bad = zip({
        ...v1,
        [stockManifestName]: JSON.stringify({
          version: "0.0.0",
          revision: base.revision,
          files: Object.fromEntries(Object.entries(v1).map(([name, text]) => [name, sha(text)])),
        }),
      });
      return [pinned(bad), bad] as const;
    },
  ],
])("refuses %s, keeps the copy in use and retries cleanly", async (_case, make) => {
  await using root = await profile();
  const good = release(v1);
  const [spec, served] = make(release({ "index.html": "<p>v2</p>" }));
  const fetchStock = server(good, served, good);
  const downloads = createStockDownloads(root.path, fetchStock);
  const kept = await downloads.ensure(pinned(good));
  const pointer = await NodeFSP.readFile(
    NodePath.join(root.path, "squoosh", "active.json"),
    "utf8",
  );

  await expect(downloads.ensure(spec)).rejects.toThrow();
  expect(downloads.resolve(spec)).toBeUndefined();
  expect(downloads.resolve(pinned(good))?.dir).toBe(kept!.dir);
  expect(await NodeFSP.readFile(NodePath.join(root.path, "squoosh", "active.json"), "utf8")).toBe(
    pointer,
  );
  expect(NodeFS.existsSync(NodePath.join(root.path, "escape.js"))).toBe(false);
  expect(NodeFS.existsSync(NodePath.join(root.path, "squoosh", "escape.js"))).toBe(false);
  expect((await NodeFSP.readdir(NodePath.join(root.path, "squoosh"))).sort()).toEqual(
    ["active.json", pinned(good).stock!.sha256].sort(),
  );

  // A retry starts from scratch and activates the next good copy, keeping the one before.
  const next = await downloads.ensure(pinned(good));
  expect(next?.dir).toBe(kept!.dir);
});

it("keeps the previous verified release beside a new one and prunes older copies", async () => {
  await using root = await profile();
  const archives = ["one()", "two()", "three()"].map((text) =>
    release({ "index.html": "<p>stock</p>", "app.js": text }),
  );
  const downloads = createStockDownloads(root.path, server(...archives));
  for (const archive of archives) await downloads.ensure(pinned(archive));
  const [, second, third] = archives.map((archive) => pinned(archive).stock!.sha256);
  expect(
    JSON.parse(await NodeFSP.readFile(NodePath.join(root.path, "squoosh", "active.json"), "utf8")),
  ).toEqual({
    sha256: third,
    previous: second,
  });
  expect((await NodeFSP.readdir(NodePath.join(root.path, "squoosh"))).sort()).toEqual(
    ["active.json", second, third].sort(),
  );
});

it("keeps the compatibility archive out of Get and limits it to its original source", async () => {
  const app = editorSourceById("super-productivity")!;
  await using root = await profile();
  const fetchStock = server();
  const downloads = createStockDownloads(root.path, fetchStock);
  await expect(downloads.ensure(app)).resolves.toBeUndefined();
  expect(fetchStock).not.toHaveBeenCalled();
  expect(legacyStock(app)?.stock?.sha256).toMatch(/^[a-f0-9]{64}$/);
  expect(legacyStock({ ...app, revision: "a".repeat(40) })).toBeUndefined();
  expect(legacyStock({ ...app, version: "21.0.0" })).toBeUndefined();
});

it("does nothing for a release that pins no stock", async () => {
  await using root = await profile();
  const fetchStock = server();
  const downloads = createStockDownloads(root.path, fetchStock);
  await expect(downloads.ensure(base)).resolves.toBeUndefined();
  expect(fetchStock).not.toHaveBeenCalled();
});

it("keeps build-editor-stock.ts CLI options aligned with sourceFirstApps", () => {
  for (const id of sourceFirstApps) expect(editorSourceById(id)).toBeDefined();
  const script = NodePath.resolve(import.meta.dirname, "../../scripts/build-editor-stock.ts");
  const result = NodeChildProcess.spawnSync(process.execPath, [script, "not-a-stock-app"], {
    encoding: "utf8",
  });
  expect(result.status).toBe(2);
  expect(result.stderr.trim()).toBe(
    `Usage: build-editor-stock.ts <${[...sourceFirstApps].join("|")}>`,
  );
});
