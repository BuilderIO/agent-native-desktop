// @effect-diagnostics nodeBuiltinImport:off -- Exercise real zip streams and atomic file replacement in a temporary cache.
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeZlib from "node:zlib";
import { expect, it, vi } from "vite-plus/test";
import { createLauncherPackages } from "./LauncherPackages.ts";

function zip(files: Record<string, string>) {
  const records: Buffer[] = [];
  const directory: Buffer[] = [];
  let offset = 0;
  for (const [path, text] of Object.entries(files)) {
    const name = Buffer.from(path);
    const data = Buffer.from(text);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50);
    local.writeUInt16LE(20, 4);
    local.writeUInt32LE(NodeZlib.crc32(data), 14);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(name.length, 26);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50);
    central.writeUInt16LE(20, 4);
    local.copy(central, 6, 4);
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

function pin(data: Buffer, version: string) {
  return {
    version,
    url: `https://example.org/${version}.zip`,
    sha256: NodeCrypto.createHash("sha256").update(data).digest("hex"),
  };
}

const origin = "t3code-dev://app";
const day = 86_400_000;
const tempCache = () => NodeFSP.mkdtempDisposable(NodePath.join(NodeOS.tmpdir(), "launcher-test-"));

it("serializes installs, respects update cadence across restarts and keeps a verified copy on failure", async () => {
  await using cache = await tempCache();
  const first = zip({ "editor-v1/index.html": "first", "editor-v1/editor.wasm": "binary" });
  const second = zip({ "index.html": "second", "docs/index.html": "docs" });
  const app = { id: "editor", web: pin(first, "1") };
  let now = day;
  const packages = createLauncherPackages(cache.path, origin, [app], () => now);
  using download = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(new Response(first));
  try {
    const open = () => packages.ensure(app.id, "weekly");
    const [installed, concurrent] = await Promise.all([open(), open()]);
    expect(concurrent).toEqual(installed);
    expect(download).toHaveBeenCalledTimes(1);
    const { url } = installed;
    const read = async () => (await packages.serve(new Request(url))).text();
    expect(await read()).toBe("first");
    const wasm = await packages.serve(new Request(url + "editor.wasm"));
    expect(wasm.headers.get("Content-Type")).toBe("application/wasm");
    expect(await wasm.text()).toBe("binary");
    packages.close();

    app.web = pin(second, "2");
    now += day;
    expect(await open()).toEqual(installed);
    expect(download).toHaveBeenCalledTimes(1);
    download.mockRejectedValueOnce(new Error("offline"));
    expect(await packages.ensure(app.id, "daily")).toEqual(installed);
    now += 6 * day;
    expect(await packages.ensure(app.id, "manual")).toEqual(installed);
    download.mockResolvedValueOnce(new Response(first));
    await expect(packages.ensure(app.id, "now")).rejects.toThrow("SHA-256");
    packages.close();
    expect(await packages.ensure(app.id, "manual")).toEqual(installed);
    expect(await read()).toBe("first");
    download.mockResolvedValueOnce(new Response(second));
    expect(await open()).toEqual({ url, version: "2", checkedAt: now });
    expect(await read()).toBe("second");
    await packages.remove(app.id);
    expect((await packages.serve(new Request(url))).status).toBe(404);
    expect(await NodeFSP.readdir(cache.path)).toEqual([]);
  } finally {
    packages.close();
  }
});

it("binds the custom style adapter to the installed root and forgets it on removal", async () => {
  await using cache = await tempCache();
  const archive = zip({
    "index.html": "<body>Art</body>",
    "nested/index.html": "<body>nested</body>",
  });
  const packages = createLauncherPackages(cache.path, origin, [
    { id: "editor", web: pin(archive, "1") },
  ]);
  using download = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(new Response(archive));
  try {
    expect(packages.version("editor")).toBeUndefined();
    const { url } = await packages.ensure("editor", "manual");
    expect(download).toHaveBeenCalledOnce();
    expect(packages.version("editor")).toBe("1");
    expect(await (await packages.serve(new Request(url))).text()).toContain("<script>");
    expect(await (await packages.serve(new Request(url + "nested/index.html"))).text()).toBe(
      "<body>nested</body>",
    );
    await packages.remove("editor");
    expect(packages.version("editor")).toBeUndefined();
  } finally {
    packages.close();
  }
});

it("limits package hosts to the catalog and serves PhotoCraft's split files without rewriting them", async () => {
  await using cache = await tempCache();
  const archive = zip({
    "web/index.html": "ok",
    "web/app/photo.part-aa": "wasm",
    "web/snippets/a.js": "root snippet",
    "web/app/snippets/b.js": "nested snippet",
    "web/snippets/b.js": "other",
  });
  const catalog = ["photocraft", "figcraft"].map((id) => ({ id, web: pin(archive, "1") }));
  const packages = createLauncherPackages(cache.path, origin, catalog);
  using download = vi
    .spyOn(globalThis, "fetch")
    .mockImplementation(async () => new Response(archive));
  try {
    await expect(packages.ensure("unknown", "now")).rejects.toThrow();
    await expect(packages.remove("../other")).rejects.toThrow();
    expect(download).not.toHaveBeenCalled();
    const photo = await packages.ensure("photocraft", "manual");
    const fig = await packages.ensure("figcraft", "manual");
    expect(new URL(photo.url).host).not.toBe(new URL(fig.url).host);
    const request = (path: string) => packages.serve(new Request(photo.url + path));
    const part = await request("app/photo.part-aa");
    expect(part.headers.get("Content-Type")).toBe("application/octet-stream");
    expect(part.headers.get("Content-Security-Policy")).toContain(
      "sandbox allow-scripts allow-same-origin",
    );
    expect(await part.text()).toBe("wasm");
    expect(await (await request("app/snippets/a.js")).text()).toBe("root snippet");
    expect(await (await request("app/snippets/b.js")).text()).toBe("nested snippet");
    expect((await packages.serve(new Request(fig.url + "app/snippets/a.js"))).status).toBe(404);
    expect((await request("%2e%2e%2finstalled.json")).status).toBe(404);
    expect((await packages.serve(new Request(origin))).status).toBe(404);
  } finally {
    packages.close();
  }
});

it("rejects unsafe archives and rechecks the digest of cached bytes before mounting", async () => {
  await using cache = await tempCache();
  const unsafe = zip({ "web/index.html": "first", "../outside": "ignored" });
  const app = { id: "editor", web: pin(unsafe, "1") };
  const packages = createLauncherPackages(cache.path, origin, [app]);
  using download = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(new Response(unsafe));
  try {
    await expect(packages.ensure(app.id, "now")).rejects.toThrow("invalid relative path");
    const archive = zip({ "index.html": "verified" });
    app.web = pin(archive, "2");
    download.mockResolvedValueOnce(new Response(archive));
    const { url } = await packages.ensure(app.id, "now");
    packages.close();
    await NodeFSP.writeFile(NodePath.join(cache.path, app.id, app.web.sha256 + ".zip"), "corrupt");
    download.mockRejectedValueOnce(new Error("offline"));
    await expect(packages.ensure(app.id, "manual")).rejects.toThrow("offline");
    expect((await packages.serve(new Request(url))).status).toBe(404);
  } finally {
    packages.close();
  }
});
