// oxlint-disable effecttsgo/node-builtin-import -- Disk-backed Pireel media handler for the managed Electron session.
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";

interface LibraryRow {
  readonly id: string;
  readonly url: string;
  readonly thumb_url: string | null;
  readonly label: string | null;
  readonly kind: "image" | "video" | "audio";
  readonly source: string;
  readonly width: number | null;
  readonly height: number | null;
  readonly created_at: number;
}

type MaterialKind = LibraryRow["kind"];

// Upstream allowlist minus SVG: served bytes must never be active content.
const EXT_BY_MIME: Readonly<Record<string, string>> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/webp": "webp",
  "image/gif": "gif",
  "video/mp4": "mp4",
  "video/webm": "webm",
  "audio/mp4": "m4a",
  "audio/mpeg": "mp3",
};
const MIME_BY_EXT: Readonly<Record<string, string>> = Object.fromEntries(
  Object.entries(EXT_BY_MIME).map(([mime, ext]) => [ext, mime]),
);
const MAX_BYTES = 100 * 1024 * 1024;
const MEDIA_SEGMENT = /^([a-f0-9]{32})\.([a-z0-9]+)$/;
const UPLOAD_PATH = /^\/api\/me\/uploads\/([^/]+)$/;
const KINDS: ReadonlySet<string> = new Set(["image", "video", "audio"]);

function json(body: unknown, status = 200, extra?: Readonly<Record<string, string>>): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", ...extra },
  });
}

async function readBounded(request: Request, limit = MAX_BYTES): Promise<Uint8Array | Response> {
  const declared = Number(request.headers.get("content-length") ?? "");
  if (Number.isFinite(declared) && declared > limit) return json({ error: "too_large" }, 413);
  if (!request.body) return new Uint8Array(0);
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > limit) {
      await reader.cancel().catch(() => undefined);
      return json({ error: "too_large" }, 413);
    }
    chunks.push(value);
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}

function safeMaterialUrl(value: unknown): string | null {
  if (typeof value !== "string" || !value.startsWith("/local-assets/")) return null;
  const match = MEDIA_SEGMENT.exec(value.slice("/local-assets/".length));
  return match && Object.hasOwn(MIME_BY_EXT, match[2] ?? "") ? value : null;
}

function boundedNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : null;
}

function normalizeRow(value: unknown): LibraryRow | null {
  if (typeof value !== "object" || value === null) return null;
  const row = value as Record<string, unknown>;
  const url = safeMaterialUrl(row.url);
  if (typeof row.id !== "string" || row.id.length === 0 || row.id.length > 128) return null;
  if (!url || typeof row.kind !== "string" || !KINDS.has(row.kind)) return null;
  if (typeof row.created_at !== "number" || !Number.isFinite(row.created_at)) return null;
  return {
    id: row.id,
    url,
    thumb_url: safeMaterialUrl(row.thumb_url),
    label: typeof row.label === "string" ? row.label.slice(0, 1024) : null,
    kind: row.kind as MaterialKind,
    source:
      typeof row.source === "string" && row.source.length > 0 ? row.source.slice(0, 64) : "local",
    width: boundedNumber(row.width),
    height: boundedNumber(row.height),
    created_at: row.created_at,
  };
}

type RangeParse =
  | { readonly kind: "full" }
  | { readonly kind: "range"; readonly start: number; readonly end: number }
  | { readonly kind: "unsatisfiable" };

function parseRange(header: string | null, size: number): RangeParse {
  if (!header || header.includes(",")) return { kind: "full" };
  const match = /^bytes=(\d*)-(\d*)$/i.exec(header.trim());
  if (!match || (match[1] === "" && match[2] === "")) return { kind: "full" };
  if (size === 0) return { kind: "unsatisfiable" };
  const bigSize = BigInt(size);
  if (match[1] === "") {
    const suffix = BigInt(match[2] ?? "");
    if (suffix === 0n) return { kind: "unsatisfiable" };
    return { kind: "range", start: suffix >= bigSize ? 0 : size - Number(suffix), end: size - 1 };
  }
  const startBig = BigInt(match[1] ?? "");
  if (startBig >= bigSize) return { kind: "unsatisfiable" };
  const start = Number(startBig);
  const endText = match[2] ?? "";
  const end = endText === "" || BigInt(endText) >= bigSize ? size - 1 : Number(BigInt(endText));
  return end < start ? { kind: "unsatisfiable" } : { kind: "range", start, end };
}

export function createPireelMedia(dirRaw: string): (request: Request) => Promise<Response> {
  const dir = NodePath.resolve(dirRaw);
  const indexPath = NodePath.join(dir, "index.json");

  let chain: Promise<unknown> = Promise.resolve();
  const withIndexLock = <T>(fn: () => Promise<T>): Promise<T> => {
    const run = chain.then(fn, fn);
    chain = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  };

  let tmpCounter = 0;
  const writeAtomic = async (dest: string, data: Uint8Array): Promise<void> => {
    await NodeFSP.mkdir(dir, { recursive: true });
    tmpCounter += 1;
    const tmp = NodePath.join(
      dir,
      `.tmp-${process.pid}-${tmpCounter}-${NodeCrypto.randomBytes(6).toString("hex")}`,
    );
    let handle: NodeFSP.FileHandle | undefined;
    try {
      handle = await NodeFSP.open(tmp, "wx");
      await handle.writeFile(data);
      await handle.sync().catch(() => undefined);
      await handle.close();
      handle = undefined;
      // Rename replaces a planted symlink itself instead of following it.
      await NodeFSP.rename(tmp, dest);
    } finally {
      await handle?.close().catch(() => undefined);
      await NodeFSP.unlink(tmp).catch(() => undefined);
    }
  };

  const readIndex = async (): Promise<LibraryRow[]> => {
    try {
      const info = await NodeFSP.lstat(indexPath);
      if (!info.isFile() || info.isSymbolicLink()) return [];
      const parsed = JSON.parse(await NodeFSP.readFile(indexPath, "utf8")) as unknown;
      if (!Array.isArray(parsed)) return [];
      return parsed.flatMap((row) => {
        const normalized = normalizeRow(row);
        return normalized ? [normalized] : [];
      });
    } catch {
      return [];
    }
  };

  const writeIndex = (rows: readonly LibraryRow[]): Promise<void> =>
    writeAtomic(indexPath, Buffer.from(JSON.stringify(rows, null, 2)));

  const openMedia = async (
    name: string,
  ): Promise<{ handle: NodeFSP.FileHandle; size: number } | null> => {
    const path = NodePath.join(dir, name);
    const info = await NodeFSP.lstat(path).catch(() => null);
    if (!info?.isFile() || info.isSymbolicLink()) return null;
    const realDir = await NodeFSP.realpath(dir).catch(() => null);
    const realFile = await NodeFSP.realpath(path).catch(() => null);
    if (!realDir || !realFile || NodePath.dirname(realFile) !== realDir) return null;
    const handle = await NodeFSP.open(path, "r").catch(() => null);
    if (!handle) return null;
    const stat = await handle.stat().catch(() => null);
    if (!stat?.isFile() || stat.dev !== info.dev || stat.ino !== info.ino) {
      await handle.close().catch(() => undefined);
      return null;
    }
    return { handle, size: stat.size };
  };

  const serveMedia = async (request: Request, segment: string): Promise<Response> => {
    const match = MEDIA_SEGMENT.exec(segment);
    const mime = match ? MIME_BY_EXT[match[2] ?? ""] : undefined;
    if (!match || !mime) return json({ error: "not_found" }, 404);
    const opened = await openMedia(`${match[1]}.${match[2]}`);
    if (!opened) return json({ error: "not_found" }, 404);
    try {
      const { handle, size } = opened;
      const parsed = parseRange(request.headers.get("range"), size);
      if (parsed.kind === "unsatisfiable") {
        return json({ error: "range_not_satisfiable" }, 416, {
          "content-range": `bytes */${size}`,
          "accept-ranges": "bytes",
        });
      }
      const start = parsed.kind === "range" ? parsed.start : 0;
      const end = parsed.kind === "range" ? parsed.end : size - 1;
      const length = size === 0 ? 0 : end - start + 1;
      const headers: Record<string, string> = {
        "content-type": mime,
        "content-length": String(length),
        "accept-ranges": "bytes",
        "cache-control": "public, max-age=31536000, immutable",
        "x-content-type-options": "nosniff",
        "content-security-policy": "default-src 'none'; sandbox",
      };
      if (parsed.kind === "range") {
        headers["content-range"] = `bytes ${start}-${end}/${size}`;
      }
      if (request.method === "HEAD" || length === 0) {
        return new Response(null, { status: parsed.kind === "range" ? 206 : 200, headers });
      }
      const buffer = new Uint8Array(length);
      const { bytesRead } = await handle.read(buffer, 0, length, start);
      return new Response(buffer.subarray(0, bytesRead), {
        status: parsed.kind === "range" ? 206 : 200,
        headers: { ...headers, "content-length": String(bytesRead) },
      });
    } finally {
      await opened.handle.close().catch(() => undefined);
    }
  };

  return async (request: Request): Promise<Response> => {
    let url: URL;
    try {
      url = new URL(request.url);
    } catch {
      return json({ error: "bad_request" }, 400);
    }
    const pathname = url.pathname;
    const method = request.method.toUpperCase();

    if (pathname === "/local-assets") {
      if (method !== "POST") return json({ error: "method_not_allowed" }, 405, { allow: "POST" });
      const mime =
        (request.headers.get("content-type") ?? "").split(";")[0]?.trim().toLowerCase() ?? "";
      const ext = Object.hasOwn(EXT_BY_MIME, mime) ? EXT_BY_MIME[mime] : undefined;
      if (!ext) {
        return json({ error: "unsupported_type", allowed: Object.keys(EXT_BY_MIME) }, 415);
      }
      const buf = await readBounded(request).catch(() => json({ error: "read_failed" }, 500));
      if (buf instanceof Response) return buf;
      if (buf.byteLength === 0) return json({ error: "empty_body" }, 400);
      const name = `${NodeCrypto.createHash("sha256").update(buf).digest("hex").slice(0, 32)}.${ext}`;
      try {
        await writeAtomic(NodePath.join(dir, name), buf);
      } catch {
        return json({ error: "write_failed" }, 500);
      }
      return json({ key: `/local-assets/${name}`, url: `/local-assets/${name}` });
    }

    if (pathname.startsWith("/local-assets/")) {
      if (method !== "GET" && method !== "HEAD") {
        return json({ error: "method_not_allowed" }, 405, { allow: "GET, HEAD" });
      }
      return serveMedia(request, pathname.slice("/local-assets/".length));
    }

    if (pathname === "/api/me/materials") {
      if (method !== "GET") return json({ error: "method_not_allowed" }, 405, { allow: "GET" });
      const kind = url.searchParams.get("kind");
      const rows = await withIndexLock(readIndex);
      const items = rows
        .filter((row) => !kind || row.kind === kind)
        .sort((a, b) => b.created_at - a.created_at);
      return json({ items });
    }

    if (pathname === "/api/me/uploads") {
      if (method !== "POST") return json({ error: "method_not_allowed" }, 405, { allow: "POST" });
      const buf = await readBounded(request, 16 * 1024).catch(() =>
        json({ error: "read_failed" }, 500),
      );
      if (buf instanceof Response) return buf;
      let body: Record<string, unknown>;
      try {
        const parsed = JSON.parse(
          buf.byteLength === 0 ? "{}" : new TextDecoder().decode(buf),
        ) as unknown;
        if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
          throw new Error();
        }
        body = parsed as Record<string, unknown>;
      } catch {
        return json({ error: "invalid_json" }, 400);
      }
      const uploadUrl = safeMaterialUrl(body.url);
      if (!uploadUrl || typeof body.kind !== "string" || !KINDS.has(body.kind)) {
        return json({ error: "invalid_body" }, 400);
      }
      const kind = body.kind as MaterialKind;
      const row: LibraryRow = {
        id: `local_${NodeCrypto.randomBytes(6).toString("hex")}`,
        url: uploadUrl,
        thumb_url: safeMaterialUrl(body.thumb_url) ?? (kind === "image" ? uploadUrl : null),
        label: typeof body.label === "string" ? body.label.slice(0, 1024) : null,
        kind,
        source: "local",
        width: boundedNumber(body.width),
        height: boundedNumber(body.height),
        // oxlint-disable-next-line effecttsgo/global-date -- Pireel sorts library imports by their local wall-clock time.
        created_at: Date.now(),
      };
      try {
        await withIndexLock(async () => {
          const rows = await readIndex();
          await writeIndex([...rows, row]);
        });
      } catch {
        return json({ error: "write_failed" }, 500);
      }
      return json({ ok: true, upload: row });
    }

    const deletion = UPLOAD_PATH.exec(pathname);
    if (deletion) {
      if (method !== "DELETE") {
        return json({ error: "method_not_allowed" }, 405, { allow: "DELETE" });
      }
      let id: string;
      try {
        id = decodeURIComponent(deletion[1] ?? "");
      } catch {
        return json({ error: "bad_request" }, 400);
      }
      try {
        await withIndexLock(async () => {
          const rows = await readIndex();
          // Only the record goes; content-addressed bytes may be referenced elsewhere.
          await writeIndex(rows.filter((row) => row.id !== id));
        });
      } catch {
        return json({ error: "delete_failed" }, 500);
      }
      return json({ ok: true });
    }

    return json({ error: "not_found" }, 404);
  };
}
