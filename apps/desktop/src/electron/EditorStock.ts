// oxlint-disable effecttsgo/node-builtin-import -- Release stock is verified, unpacked and activated on disk before Electron serves it.
import { fetchStoreDownload } from "./StoreDownload.ts";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import * as NodeStreamPromises from "node:stream/promises";
import * as Yauzl from "yauzl";
import type { EditorSourceSpec } from "@agent-native/shell/editorSources";

// Only older installs can need this archive. Never make it a source in the Get catalog.
// The name alone isn't enough: a later upstream revision needs its own matching plugins.
export type LegacyStockSpec = EditorSourceSpec & {
  readonly stock?: { readonly url: string; readonly size: number; readonly sha256: string };
};

export function legacyStock(spec: EditorSourceSpec): LegacyStockSpec | undefined {
  if (
    spec.id !== "super-productivity" ||
    spec.version !== "20.3.2" ||
    spec.revision !== "6b023e11b87c2e5087950ac203eea941e4d79ade"
  )
    return;
  return {
    ...spec,
    stock: {
      url: "https://github.com/BuilderIO/agent-native-desktop/releases/download/stock-super-productivity-20.3.2-7719d27b2cad/super-productivity-20.3.2.zip",
      size: 9151996,
      sha256: "7719d27b2cad345fff4bd6e6b87dbc8c922a9ea2a30df7436ae85c89f47b5546",
    },
  };
}

export const stockManifestName = "stock.json";

export interface StockManifest {
  readonly version: string;
  readonly revision: string;
  readonly files: Readonly<Record<string, string>>;
}

export interface BundledStock {
  readonly dir: string;
  readonly verifyAsset: (name: string, data: Uint8Array) => boolean;
}

type Pin = Pick<EditorSourceSpec, "version" | "revision">;

const manifests = new Map<string, { readonly stamp: string; readonly files: unknown }>();

function parse(text: string, pin: Pin): Readonly<Record<string, unknown>> | undefined {
  const manifest: unknown = JSON.parse(text);
  if (!manifest || typeof manifest !== "object") return undefined;
  if (!("version" in manifest) || manifest.version !== pin.version) return undefined;
  if (!("revision" in manifest) || manifest.revision !== pin.revision) return undefined;
  if (!("files" in manifest) || !manifest.files || typeof manifest.files !== "object")
    return undefined;
  return manifest.files as Readonly<Record<string, unknown>>;
}

// undefined: no manifest, so this is not a release stock build. null: a manifest that
// does not match this release, which must serve nothing.
export function readBundledStock(dir: string, pin: Pin): BundledStock | null | undefined {
  const file = NodePath.join(dir, stockManifestName);
  let info: NodeFS.Stats;
  try {
    info = NodeFS.statSync(file);
  } catch {
    return undefined;
  }
  const stamp = `${info.mtimeMs}:${info.size}:${pin.version}:${pin.revision}`;
  let cached = manifests.get(file);
  if (cached?.stamp !== stamp) {
    let files: unknown;
    try {
      files = parse(NodeFS.readFileSync(file, "utf8"), pin);
    } catch {
      files = undefined;
    }
    cached = { stamp, files };
    manifests.set(file, cached);
  }
  const files = cached.files as Readonly<Record<string, unknown>> | undefined;
  if (!files || typeof files["index.html"] !== "string") return null;
  return {
    dir,
    verifyAsset: (name, data) =>
      Object.hasOwn(files, name) && files[name] === NodeCrypto.hash("sha256", data),
  };
}

function listFiles(root: string, prefix = ""): string[] {
  const names: string[] = [];
  for (const entry of NodeFS.readdirSync(NodePath.join(root, prefix), { withFileTypes: true })) {
    const name = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.isDirectory()) names.push(...listFiles(root, name));
    else if (entry.isFile()) names.push(name);
    else throw new Error(`${name} is not a regular file.`);
  }
  return names;
}

export function writeStockManifest(dir: string, pin: Pin): StockManifest {
  const files: Record<string, string> = {};
  for (const name of listFiles(dir).sort()) {
    if (name === stockManifestName) continue;
    files[name] = NodeCrypto.hash("sha256", NodeFS.readFileSync(NodePath.join(dir, name)));
  }
  if (!files["index.html"]) throw new Error("The stock build has no index.html.");
  const manifest = { version: pin.version, revision: pin.revision, files };
  NodeFS.writeFileSync(
    NodePath.join(dir, stockManifestName),
    JSON.stringify(manifest, null, 2) + "\n",
  );
  return manifest;
}

// Reads every file back through the same resolver the app serves with, and requires
// exactly the files stock.json lists.
export function checkBundledStock(dir: string, pin: Pin) {
  const stock = readBundledStock(dir, pin);
  if (!stock) throw new Error("The app would not accept this stock build.");
  const names = listFiles(dir).filter((name) => name !== stockManifestName);
  for (const name of names) {
    if (!stock.verifyAsset(name, NodeFS.readFileSync(NodePath.join(dir, name))))
      throw new Error(`${name} does not match stock.json.`);
  }
  const listed = Object.keys(
    (
      JSON.parse(
        NodeFS.readFileSync(NodePath.join(dir, stockManifestName), "utf8"),
      ) as StockManifest
    ).files,
  );
  if (listed.length !== names.length) throw new Error("The stock build is missing files.");
  return names.length;
}

// Compare the installed archive with the app's own list and every generated
// asset, including UI, configuration, chunks and translations. stock.json
// alone cannot detect files that were missing before it was written.
export function checkBundledPlugins(workspace: string, installed: BundledStock) {
  // The service also discovers plugins that aren't in BUNDLED_PLUGIN_PATHS.
  const catalog = ["bundled-plugins.const.ts", "plugin.service.ts"]
    .map((name) => NodeFS.readFileSync(NodePath.join(workspace, "src/app/plugins", name), "utf8"))
    .join("\n");
  const paths = Array.from(
    catalog.matchAll(/['"](assets\/bundled-plugins\/[\w-]+)['"]/g),
    (m) => m[1]!,
  );
  if (!paths.length) throw new Error("No bundled plugins found in the app catalog.");
  for (const path of paths) {
    const folder = NodePath.join(workspace, "src", path);
    const files = NodeFS.readdirSync(folder, { recursive: true, withFileTypes: true });
    const required = new Set(["manifest.json", "plugin.js"]);
    for (const file of files) {
      if (file.isFile())
        required.add(NodePath.relative(folder, NodePath.join(file.parentPath, file.name)));
    }
    for (const file of required) {
      const name = path + "/" + file;
      const bytes = NodeFS.readFileSync(NodePath.join(installed.dir, name));
      if (!installed.verifyAsset(name, bytes)) throw new Error(`Missing plugin file: ${name}`);
    }
  }
  return paths;
}

const maxEntries = 100_000;
const maxUnpacked = 2 * 1024 ** 3;

// Unpacks a verified archive into a new directory. Only plain files and folders with
// relative names inside the target are accepted; links and anything outside fail.
async function extract(file: string, target: string) {
  const zip = await Yauzl.openPromise(file, { strictFileNames: true, autoClose: false });
  try {
    if (zip.entryCount > maxEntries) throw new Error("Too many stock entries");
    const seen = new Set<string>();
    let size = 0;
    for await (const entry of zip.eachEntry()) {
      const name = entry.fileName;
      const type = (entry.externalFileAttributes >>> 16) & 0o170000;
      const folder = name.endsWith("/");
      const parts = (folder ? name.slice(0, -1) : name).split("/");
      if (
        entry.isEncrypted() ||
        name.includes("\0") ||
        name.includes("\\") ||
        name.startsWith("/") ||
        parts.some((part) => !part || part === "." || part === "..") ||
        seen.has(name) ||
        (type && type !== (folder ? 0o040000 : 0o100000))
      )
        throw new Error("Invalid stock entry");
      seen.add(name);
      const path = NodePath.join(target, ...parts);
      if (!path.startsWith(target + NodePath.sep)) throw new Error("Invalid stock entry");
      if (folder) {
        await NodeFSP.mkdir(path, { recursive: true, mode: 0o700 });
        continue;
      }
      size += entry.uncompressedSize;
      if (size > maxUnpacked) throw new Error("Unpacked stock too large");
      await NodeFSP.mkdir(NodePath.dirname(path), { recursive: true, mode: 0o700 });
      await NodeStreamPromises.pipeline(
        await zip.openReadStreamPromise(entry),
        NodeFS.createWriteStream(path, { flags: "wx", mode: 0o600 }),
      );
    }
  } finally {
    zip.close();
  }
}

type Fetch = (url: string, init: RequestInit) => Promise<Response>;

// Release stock fetched on Get. root/<id>/<archive sha256>/ holds each verified copy and
// root/<id>/active.json names the one in use. A new copy is published only after every
// check passes; the copy in use and the one before it stay on disk.
export function createStockDownloads(root: string, fetchStock: Fetch = fetchStoreDownload) {
  const running = new Map<string, Promise<BundledStock>>();
  const appDir = (id: string) => NodePath.join(root, id);
  const pointer = (id: string) => NodePath.join(appDir(id), "active.json");

  function readActive(id: string): { sha256: string; previous?: string } | undefined {
    try {
      const value: unknown = JSON.parse(NodeFS.readFileSync(pointer(id), "utf8"));
      if (!value || typeof value !== "object" || !("sha256" in value)) return undefined;
      const sha256 = value.sha256;
      const previous = "previous" in value ? value.previous : undefined;
      if (typeof sha256 !== "string" || !/^[0-9a-f]{64}$/.test(sha256)) return undefined;
      return {
        sha256,
        ...(typeof previous === "string" && /^[0-9a-f]{64}$/.test(previous) ? { previous } : {}),
      };
    } catch {
      return undefined;
    }
  }

  // The copy for the current pin, or nothing. A copy of an earlier release is kept on
  // disk but never served for this one.
  function resolve(spec: LegacyStockSpec): BundledStock | undefined {
    const active = spec.stock && readActive(spec.id);
    if (!active || active.sha256 !== spec.stock?.sha256) return undefined;
    return readBundledStock(NodePath.join(appDir(spec.id), active.sha256), spec) ?? undefined;
  }

  async function install(
    spec: EditorSourceSpec & { stock: NonNullable<LegacyStockSpec["stock"]> },
  ) {
    const pin = spec.stock;
    await NodeFSP.mkdir(appDir(spec.id), { recursive: true, mode: 0o700 });
    await using work = await NodeFSP.mkdtempDisposable(NodePath.join(appDir(spec.id), ".get-"));
    const archive = NodePath.join(work.path, "stock.zip");
    const response = await fetchStock(pin.url, {
      credentials: "omit",
      signal: AbortSignal.timeout(30 * 60_000),
    });
    if (!response.ok || !response.body)
      throw new Error(`${spec.name} download failed (${response.status}).`);
    const length = Number(response.headers.get("content-length") ?? pin.size);
    if (length !== pin.size) throw new Error(`${spec.name} download has the wrong size.`);
    const hash = NodeCrypto.createHash("sha256");
    let bytes = 0;
    await NodeStreamPromises.pipeline(
      response.body,
      async function* (stream) {
        for await (const chunk of stream as AsyncIterable<Uint8Array>) {
          bytes += chunk.byteLength;
          if (bytes > pin.size) throw new Error(`${spec.name} download has the wrong size.`);
          hash.update(chunk);
          yield chunk;
        }
      },
      NodeFS.createWriteStream(archive, { flags: "wx", mode: 0o600 }),
    );
    if (bytes !== pin.size) throw new Error(`${spec.name} download has the wrong size.`);
    if (hash.digest("hex") !== pin.sha256)
      throw new Error(`${spec.name} download did not match its pinned digest.`);
    const unpacked = NodePath.join(work.path, "stock");
    await NodeFSP.mkdir(unpacked, { mode: 0o700 });
    await extract(archive, unpacked);
    checkBundledStock(unpacked, spec);

    const target = NodePath.join(appDir(spec.id), pin.sha256);
    const before = readActive(spec.id);
    if (before?.sha256 !== pin.sha256) await NodeFSP.rm(target, { recursive: true, force: true });
    await NodeFSP.rename(unpacked, target);
    const next = {
      sha256: pin.sha256,
      ...(before && before.sha256 !== pin.sha256 ? { previous: before.sha256 } : {}),
    };
    const temp = NodePath.join(work.path, "active.json");
    await NodeFSP.writeFile(temp, JSON.stringify(next) + "\n", { mode: 0o600 });
    await NodeFSP.rename(temp, pointer(spec.id));
    const keep = new Set([next.sha256, next.previous]);
    for (const entry of await NodeFSP.readdir(appDir(spec.id))) {
      if (/^[0-9a-f]{64}$/.test(entry) && !keep.has(entry))
        await NodeFSP.rm(NodePath.join(appDir(spec.id), entry), { recursive: true, force: true });
    }
    const stock = resolve(spec);
    if (!stock) throw new Error(`${spec.name} could not be opened after download.`);
    return stock;
  }

  return {
    resolve,
    async remove(spec: EditorSourceSpec) {
      if (running.has(spec.id)) throw new Error("Wait for the app download to finish.");
      const dir = appDir(spec.id);
      for (const path of [root, dir]) {
        const stat = await NodeFSP.lstat(path).catch((error: NodeJS.ErrnoException) => {
          if (error.code !== "ENOENT") throw error;
          return undefined;
        });
        if (!stat) return;
        if (!stat.isDirectory()) throw new Error("Invalid editor download folder.");
      }
      const active = readActive(spec.id);
      if (!active) return;
      for (const digest of [active.sha256, active.previous]) {
        if (digest) await NodeFSP.rm(NodePath.join(dir, digest), { recursive: true, force: true });
      }
      await NodeFSP.rm(pointer(spec.id), { force: true });
      if (!(await NodeFSP.readdir(dir)).length) await NodeFSP.rmdir(dir);
    },
    // Downloads and activates the pinned stock when it is not already in use. Returns
    // undefined when this release pins none. Concurrent Gets share one download.
    async ensure(spec: LegacyStockSpec): Promise<BundledStock | undefined> {
      if (!spec.stock) return undefined;
      const ready = resolve(spec);
      if (ready) return ready;
      const pending = running.get(spec.id);
      if (pending) return pending;
      const job = install({ ...spec, stock: spec.stock }).finally(() => running.delete(spec.id));
      running.set(spec.id, job);
      return job;
    },
  };
}
