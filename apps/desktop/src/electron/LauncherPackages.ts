// @effect-diagnostics nodeBuiltinImport:off -- The desktop cache streams verified zip entries directly into Electron responses.
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import * as NodeStream from "node:stream";
import * as NodeStreamPromises from "node:stream/promises";
import * as Mime from "effect/http/Mime";
import * as Option from "effect/Option";
import * as Yauzl from "yauzl";
import { editorStylesScript } from "./EditorStylesGuest.ts";
import { editorThemeScript } from "./EditorThemeGuest.ts";
import { photoImportScript } from "./PhotoImport.ts";
import { figcraftTabsScript } from "./FigcraftTabs.ts";

interface Release {
  readonly version: string;
  readonly sha256: string;
  readonly url: string;
}

type Frequency = "manual" | "daily" | "weekly" | "now";
const day = 86_400_000;
const intervals = { manual: Infinity, daily: day, weekly: 7 * day, now: 0 };
const maxDownload = 256 * 1024 * 1024;
const digest = /^[a-f0-9]{64}$/;

// Archive paths never become filesystem paths. Only the selected web root is addressable.
async function mount(file: string, sha256: string) {
  const hash = NodeCrypto.createHash("sha256");
  if ((await NodeFSP.stat(file)).size > maxDownload) throw new Error("Package too large");
  await NodeStreamPromises.pipeline(NodeFS.createReadStream(file), hash);
  if (hash.digest("hex") !== sha256) throw new Error("Package SHA-256 mismatch");

  const zip = await Yauzl.openPromise(file, { strictFileNames: true, autoClose: false });
  try {
    const files = new Map<string, Yauzl.Entry>();
    let size = 0;
    if (zip.entryCount > 10_000) throw new Error("Too many package entries");
    for await (const entry of zip.eachEntry()) {
      const name = entry.fileName;
      const type = (entry.externalFileAttributes >>> 16) & 0o170000;
      size += entry.uncompressedSize;
      if (size > 1024 ** 3) throw new Error("Unpacked package too large");
      if (name.endsWith("/") && (!type || type === 0o040000)) continue;
      if (
        (type && type !== 0o100000) ||
        entry.isEncrypted() ||
        files.has(name) ||
        name.includes("\0") ||
        name.split("/").some((part) => !part || part === ".")
      )
        throw new Error("Invalid package entry");
      files.set(name, entry);
    }
    const roots = files.has("index.html")
      ? ["index.html"]
      : [...files.keys()].filter((name) => /^[^/]+\/index\.html$/.test(name));
    if (roots.length !== 1) throw new Error("Expected one package entry point");
    const root = roots[0]!.slice(0, -"index.html".length);
    return { zip, files, root };
  } catch (error) {
    zip.close();
    throw error;
  }
}

type Mounted = Awaited<ReturnType<typeof mount>> & {
  sha256: string;
  version: string;
  checkedAt: number;
};

async function fromDisk(directory: string, sha256: string) {
  return mount(NodePath.join(directory, sha256 + ".zip"), sha256).catch(() => undefined);
}

async function cached(directory: string, release: Release): Promise<Mounted | undefined> {
  try {
    const { sha256, version, checkedAt } = JSON.parse(
      await NodeFSP.readFile(NodePath.join(directory, "installed.json"), "utf8"),
    );
    if (
      typeof sha256 === "string" &&
      digest.test(sha256) &&
      typeof version === "string" &&
      Number.isSafeInteger(checkedAt)
    ) {
      const archive = await fromDisk(directory, sha256);
      if (archive) return { ...archive, sha256, version, checkedAt };
    }
  } catch {
    // A quit between writing the ZIP and publishing the index can leave only the verified ZIP.
  }
  const pinned = await fromDisk(directory, release.sha256);
  if (pinned) return { ...pinned, version: release.version, sha256: release.sha256, checkedAt: 0 };
}

async function download(directory: string, release: Release, cancel?: AbortSignal) {
  const timeout = AbortSignal.timeout(120_000);
  const signal = cancel ? AbortSignal.any([timeout, cancel]) : timeout;
  // @effect-diagnostics-next-line globalFetch:off -- Stream the public release without Electron session cookies.
  const response = await fetch(release.url, {
    credentials: "omit",
    signal,
  });
  if (!response.ok || !response.body)
    throw new Error(`Package download failed (${response.status})`);
  const temp = NodePath.join(directory, NodeCrypto.randomUUID() + ".tmp");
  try {
    let bytes = 0;
    await NodeStreamPromises.pipeline(
      response.body,
      async function* (stream) {
        for await (const chunk of stream) {
          bytes += chunk.byteLength;
          if (bytes > maxDownload) throw new Error("Package too large");
          yield chunk;
        }
      },
      NodeFS.createWriteStream(temp, { flags: "wx", mode: 0o600 }),
      { signal },
    );
    const archive = await mount(temp, release.sha256);
    try {
      signal.throwIfAborted();
      await NodeFSP.rename(temp, NodePath.join(directory, release.sha256 + ".zip"));
      return archive;
    } catch (error) {
      archive.zip.close();
      throw error;
    }
  } finally {
    await NodeFSP.rm(temp, { force: true });
  }
}

export interface LauncherEditionOverride {
  readonly dir: string;
  readonly id: string;
}

async function readEditionFile(
  root: string,
  name: string,
): Promise<Uint8Array<ArrayBuffer> | undefined> {
  if (name.includes("\0") || name.includes("\\")) return undefined;
  const parts = name.split("/");
  if (parts.some((part) => !part || part === "." || part === "..")) return undefined;
  const rootStat = await NodeFSP.lstat(root).catch(() => undefined);
  if (!rootStat?.isDirectory()) return undefined;
  let current = root;
  for (let i = 0; i < parts.length; i++) {
    current = NodePath.join(current, parts[i]!);
    const info = await NodeFSP.lstat(current).catch(() => undefined);
    if (!info) return undefined;
    if (i < parts.length - 1) {
      if (!info.isDirectory()) return undefined;
    } else {
      if (!info.isFile() || info.nlink !== 1 || info.size > maxDownload) return undefined;
      return Uint8Array.from(await NodeFSP.readFile(current));
    }
  }
  return undefined;
}

export function createLauncherPackages(
  base: string,
  origin: string,
  catalog: readonly { readonly id: string; readonly web?: Release }[],
  now = Date.now,
  options?: {
    readonly resolveEdition?: (id: string) => Promise<LauncherEditionOverride | undefined>;
    readonly onBeforeUpgrade?: (context: {
      readonly id: string;
      readonly from: { readonly version: string; readonly sha256: string };
      readonly to: { readonly version: string; readonly sha256: string };
    }) => void | Promise<void>;
  },
) {
  const mounted = new Map<string, Mounted>();
  const pending = new Map<string, Promise<unknown>>();
  const staging = new Map<string, { controller: AbortController; done: Promise<void> }>();
  const scheme = new URL(origin).protocol;
  const policy = [
    "default-src 'self'",
    "script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval'",
    "style-src 'self' 'unsafe-inline'",
    "connect-src 'self' blob:",
    "img-src 'self' blob: data:",
    "worker-src 'self' blob:",
    "media-src 'self' blob: data:",
    "font-src 'self' data:",
    "frame-src 'none'",
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'none'",
    `frame-ancestors ${origin}`,
    "sandbox allow-scripts allow-same-origin allow-downloads",
  ].join("; ");

  async function serialize<T>(
    id: string,
    work: (directory: string, release: Release) => Promise<T>,
  ) {
    const release = catalog.find((app) => app.id === id)?.web;
    if (
      !release ||
      !/^[a-z0-9-]+$/.test(id) ||
      !digest.test(release.sha256) ||
      !release.url.startsWith("https://")
    )
      throw new Error("Unknown launcher package");
    const task = (pending.get(id) ?? Promise.resolve())
      .catch(() => {})
      .then(() => work(NodePath.join(base, id), release));
    pending.set(id, task);
    try {
      return await task;
    } finally {
      if (pending.get(id) === task) pending.delete(id);
    }
  }

  return {
    version(id: string) {
      return mounted.get(id)?.version;
    },
    ensure(id: string, frequency: Frequency) {
      return serialize(id, async (directory, release) => {
        const url = `${scheme}//${id}.artcraft.invalid/`;
        const current = mounted.get(id) ?? (await cached(directory, release));
        if (current) mounted.set(id, current);
        const checkedAt = now();
        const existing = current && { url, version: current.version, checkedAt: current.checkedAt };
        const stagingJob = staging.get(id);
        if (
          existing &&
          frequency !== "now" &&
          (frequency === "manual" ||
            stagingJob ||
            (checkedAt >= existing.checkedAt &&
              checkedAt - existing.checkedAt < intervals[frequency]))
        )
          return existing;
        if (stagingJob) await stagingJob.done;

        // The bundled catalog is authoritative. Never follow an unpinned "latest" release.
        const { version, sha256 } = release;
        const staged =
          current?.sha256 === sha256 ? current : current && (await fromDisk(directory, sha256));
        if (!staged && existing && frequency !== "now") {
          // Keep the mounted release serving every request for this session. A later open
          // verifies and promotes the staged bytes, without reloading a live canvas.
          const controller = new AbortController();
          const done = download(directory, release, controller.signal)
            .then((archive) => archive.zip.close())
            .catch(() => {
              // A failed automatic check leaves the working edition and timestamp untouched.
            })
            .finally(() => staging.delete(id));
          staging.set(id, { controller, done });
          return existing;
        }
        if (!current) await NodeFSP.mkdir(directory, { recursive: true, mode: 0o700 });
        const next = staged ?? (await download(directory, release));
        if (current && current !== next && current.sha256 !== sha256 && options?.onBeforeUpgrade) {
          try {
            await options.onBeforeUpgrade({
              id,
              from: { version: current.version, sha256: current.sha256 },
              to: { version, sha256 },
            });
          } catch (error) {
            next.zip.close();
            if (existing && frequency !== "now") return existing;
            throw error;
          }
        }
        const temp = NodePath.join(directory, NodeCrypto.randomUUID() + ".tmp");
        try {
          await NodeFSP.writeFile(temp, JSON.stringify({ version, sha256, checkedAt }), {
            flag: "wx",
            mode: 0o600,
          });
          await NodeFSP.rename(temp, NodePath.join(directory, "installed.json"));
        } catch (error) {
          if (next !== current) next.zip.close();
          await NodeFSP.rm(temp, { force: true }).catch(() => {});
          if (existing && frequency !== "now") return existing;
          throw error;
        }
        mounted.set(id, { ...next, version, sha256, checkedAt });
        if (current && current !== next) {
          current.zip.close();
          await NodeFSP.rm(NodePath.join(directory, current.sha256 + ".zip"), {
            force: true,
          }).catch(() => {});
        }
        return { url, version, checkedAt };
      });
    },

    remove(id: string) {
      return serialize(id, async (directory) => {
        const job = staging.get(id);
        job?.controller.abort();
        await job?.done;
        mounted.get(id)?.zip.close();
        mounted.delete(id);
        await NodeFSP.rm(directory, { recursive: true, force: true });
      });
    },

    async serve(request: Request) {
      const url = new URL(request.url);
      const id = /^([a-z0-9-]+)\.artcraft\.invalid$/.exec(url.host)?.[1];
      const app = id && mounted.get(id);
      if (!app || url.protocol !== scheme) return new Response(null, { status: 404 });
      if (request.method !== "GET" && request.method !== "HEAD")
        return new Response(null, { status: 405 });
      const name = Option.getOrNull(
        Option.liftThrowable(decodeURIComponent)(url.pathname.slice(1) || "index.html"),
      );
      if (!name) return new Response(null, { status: 400 });
      const headers = {
        "Content-Type": Option.getOrElse(Mime.getType(name), () => "application/octet-stream"),
        "Content-Security-Policy": policy,
        "X-Content-Type-Options": "nosniff",
        "Cache-Control": "no-store",
        "Permissions-Policy":
          "camera=(), microphone=(), geolocation=(), display-capture=(), clipboard-read=(), usb=(), serial=(), hid=()",
      };
      const injectIndex = (html: string) => {
        const script =
          editorStylesScript(origin) +
          editorThemeScript(url, app, origin) +
          (figcraftTabsScript(url, app, origin) ?? "") +
          photoImportScript(url, app, origin);
        return script ? html.replace(/<\/body>/i, () => script + "</body>") : html;
      };
      const edition = await options?.resolveEdition?.(id);
      if (edition) {
        let data = await readEditionFile(edition.dir, name);
        if (!data && id === "photocraft" && name.startsWith("app/snippets/")) {
          data = await readEditionFile(edition.dir, name.slice(4));
        }
        if (!data) return new Response(null, { status: 404 });
        const content =
          request.method === "HEAD"
            ? null
            : name === "index.html"
              ? injectIndex(new TextDecoder("utf-8").decode(data))
              : data;
        return new Response(content, { headers });
      }
      let entry = app.files.get(app.root + name);
      // PhotoCraft 0.24.6 imports its root snippets relative to app/photocraft-web.js.
      if (!entry && id === "photocraft" && name.startsWith("app/snippets/")) {
        entry = app.files.get(app.root + name.slice(4));
      }
      if (!entry) return new Response(null, { status: 404 });
      const body =
        request.method === "HEAD"
          ? null
          : (NodeStream.Readable.toWeb(
              await app.zip.openReadStreamPromise(entry),
            ) as ReadableStream<Uint8Array>);
      const content =
        body && name === "index.html" ? injectIndex(await new Response(body).text()) : body;
      return new Response(content, { headers });
    },

    close() {
      for (const job of staging.values()) job.controller.abort();
      for (const app of mounted.values()) app.zip.close();
      mounted.clear();
    },
  };
}
