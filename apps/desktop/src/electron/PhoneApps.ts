// oxlint-disable effecttsgo/node-builtin-import -- The Electron launcher serves a verified web build over a private Unix socket.
// oxlint-disable effecttsgo/global-timers -- A lease bounds the lifetime of idle WebViews and their pinned assets.
import { posthogTarget } from "./PosthogShell.ts";
import * as NodeHttp from "node:http";
import * as NodeFSP from "node:fs/promises";
import * as NodeCrypto from "node:crypto";
import * as NodeNet from "node:net";
import * as NodeStream from "node:stream";
import * as Mime from "effect/http/Mime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import type { PhoneApp, DesktopTelemetryQueryHandoffStatus } from "@t3tools/contracts";

type Open = NonNullable<DesktopTelemetryQueryHandoffStatus["open"]>;
type Guest = { port: number; bearer: string; ended: Promise<unknown>; release: () => void };
type Site = {
  posthog?: (request: Request) => Promise<Response>;
  files: Map<string, Buffer>;
  headers?: Record<string, string>;
  guest?: Guest;
};
export interface PhoneApps {
  list(): Promise<readonly PhoneApp[]>;
  open(input: Open): Promise<void>;
  /** Ends the launch serving `channel`, when the phone closes that app. */
  close(channel: string): void;
  dispose(): void;
}

function allowed(req: NodeHttp.IncomingMessage) {
  const host = req.headers.host;
  return (
    (host === "t3lo.test:8123" || host === "localhost:8123") &&
    (!req.headers.origin || req.headers.origin === "http://" + host) &&
    req.url?.startsWith("/") &&
    !req.url.startsWith("//")
  );
}

function upstream(guest: Guest, req: NodeHttp.IncomingMessage, upgrade = false) {
  const headers: NodeHttp.OutgoingHttpHeaders = { authorization: "Bearer " + guest.bearer };
  for (const name of [
    "content-type",
    "content-encoding",
    "content-length",
    "accept",
    "range",
    "if-none-match",
  ]) {
    if (req.headers[name]) headers[name] = req.headers[name];
  }
  if (upgrade) {
    headers.upgrade = "websocket";
    headers.connection = "Upgrade";
    headers["sec-websocket-version"] = "13";
    headers["sec-websocket-key"] = req.headers["sec-websocket-key"];
    if (req.headers["sec-websocket-protocol"])
      headers["sec-websocket-protocol"] = req.headers["sec-websocket-protocol"];
  }
  return NodeHttp.request({
    host: "127.0.0.1",
    port: guest.port,
    path: req.url,
    method: req.method,
    headers,
    agent: false,
  });
}

async function serveAnalytics(
  handle: NonNullable<Site["posthog"]>,
  req: NodeHttp.IncomingMessage,
  res: NodeHttp.ServerResponse,
  url: URL,
) {
  if (req.method !== "GET" && req.method !== "HEAD" && req.method !== "POST")
    return res.writeHead(405).end();
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 1024 * 1024) return res.writeHead(413).end();
    chunks.push(chunk);
  }
  const response = await handle(
    new Request(url, {
      method: req.method,
      headers: { "Content-Type": req.headers["content-type"] ?? "application/json" },
      ...(req.method === "POST" ? { body: Buffer.concat(chunks) } : {}),
    }),
  );
  res.writeHead(response.status, {
    "Content-Type": response.headers.get("Content-Type") ?? "application/json",
    "Cache-Control": "no-store",
    "Content-Security-Policy": "default-src 'none'",
    "X-Content-Type-Options": "nosniff",
  });
  res.end(Buffer.from(await response.arrayBuffer()));
}

function mime(name: string) {
  return Option.getOrElse(Mime.getType(name), () => "application/octet-stream");
}

function siteHeaders(site: Site) {
  return {
    "Cache-Control": "no-store",
    "Content-Security-Policy":
      "default-src 'self' blob: data:; script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval' blob:; style-src 'self' 'unsafe-inline'; connect-src 'self' ws://t3lo.test:8123; frame-src 'none'; form-action 'none'; frame-ancestors 'none'; object-src 'none'; base-uri 'none'",
    ...site.headers,
    "Referrer-Policy": "no-referrer",
    "Permissions-Policy":
      "camera=(), microphone=(), geolocation=(), display-capture=(), clipboard-read=()",
    "X-Content-Type-Options": "nosniff",
  };
}

// A version byte from the native client on a separate, launch-scoped socket. No
// URL or header inside a guest page can switch its HTTP socket to this stream.
function sendFiles(socket: NodeNet.Socket, { id, version }: Open, site: Site) {
  socket.on("error", () => socket.destroy());
  const receive = () => {
    const request: Buffer | null = socket.read(33);
    if (!request) return;
    socket.off("readable", receive);
    if (request[0] !== 1) return socket.destroy();
    const files = [];
    const bodies: Buffer[] = [];
    let size = 0;
    for (const [path, data] of site.files) {
      const parts = path.split("/");
      if (path.endsWith(".map") || parts.some((part) => part.startsWith("."))) continue;
      size += data.length;
      if (
        parts.includes("") ||
        /[\\\x00-\x1f\x7f]/.test(path) ||
        path.normalize() !== path ||
        Buffer.byteLength(path) > 1024 ||
        files.length >= 10000 ||
        data.length > 64 * 1024 * 1024 ||
        size > 256 * 1024 * 1024
      )
        return socket.destroy();
      files.push({
        path,
        size: data.length,
        mime: mime(path),
        sha256: NodeCrypto.hash("sha256", data),
      });
      bodies.push(data);
    }
    const manifest = Buffer.from(
      JSON.stringify({ id, version, policy: site.headers ? "personal" : "static", files }),
    );
    if (manifest.length > 4 * 1024 * 1024) return socket.destroy();
    const length = Buffer.alloc(8);
    length.writeUInt32BE(4 + manifest.length + size);
    length.writeUInt32BE(manifest.length, 4);
    // Compare the entire archive including actual file bytes, even at the same saved version.
    const hash = NodeCrypto.createHash("sha256").update(length.subarray(4)).update(manifest);
    for (const body of bodies) hash.update(body);
    if (hash.digest().equals(request.subarray(1))) return socket.end(Buffer.alloc(4));
    NodeStream.pipeline(
      NodeStream.Readable.from([length, manifest, ...bodies], { objectMode: false }),
      socket,
      () => {},
    );
  };
  socket.on("readable", receive);
}

function serve(site: Site, req: NodeHttp.IncomingMessage, res: NodeHttp.ServerResponse) {
  const reject = (status: number) => res.writeHead(status).end();
  if (!allowed(req)) return reject(403);
  const url = URL.parse(req.url!, "http://localhost");
  if (!url || url.origin !== "http://localhost") return reject(400);
  if (site.posthog) {
    const target = posthogTarget(url.pathname);
    if (
      target.kind === "config" ||
      target.kind === "preflight" ||
      target.kind === "missing" ||
      url.pathname.startsWith("/uploaded_media/")
    ) {
      void serveAnalytics(site.posthog, req, res, url).catch(() => res.destroy());
      return;
    }
    if (target.kind === "shell") url.pathname = "/index.html";
    else url.pathname = "/" + target.name;
  }
  if (
    site.guest &&
    (url.pathname.startsWith("/api/") || url.pathname === "/.well-known/t3/environment")
  ) {
    if (url.pathname.startsWith("/api/auth/") && url.pathname !== "/api/auth/session")
      return reject(403);
    if (req.method !== "GET" && req.method !== "HEAD" && req.method !== "POST") return reject(405);
    const client = upstream(site.guest, req);
    client.on("error", () => res.destroy());
    res.on("close", () => client.destroy());
    client.on("response", (reply) => {
      const { headers } = reply;
      delete headers["set-cookie"];
      res.writeHead(reply.statusCode ?? 502, headers);
      reply.pipe(res);
    });
    req.pipe(client);
    return;
  }
  if (req.method !== "GET" && req.method !== "HEAD") return reject(405);
  let name;
  try {
    name = decodeURIComponent(url.pathname.slice(1)) || "index.html";
  } catch {
    return reject(400);
  }
  if (name.endsWith(".map") || name.split("/").some((x) => x.startsWith("."))) return reject(404);
  if (!site.files.has(name) && req.headers.accept?.includes("text/html")) name = "index.html";
  const bytes = site.files.get(name);
  if (!bytes) return reject(404);
  res.writeHead(200, {
    "Content-Type": mime(name),
    "Content-Length": bytes.length,
    ...siteHeaders(site),
  });
  res.end(req.method === "HEAD" ? undefined : bytes);
}

function upgradeGuest(
  guest: Guest,
  req: NodeHttp.IncomingMessage,
  socket: NodeStream.Duplex,
  head: Buffer,
) {
  if (
    !allowed(req) ||
    req.method !== "GET" ||
    req.headers.upgrade?.toLowerCase() !== "websocket" ||
    !req.headers["sec-websocket-key"] ||
    URL.parse(req.url!, "http://localhost")?.pathname !== "/ws"
  )
    return socket.destroy();
  const client = upstream(guest, req, true);
  client.on("error", () => socket.destroy());
  client.on("response", (reply) => {
    reply.destroy();
    socket.destroy();
  });
  socket.on("error", () => client.destroy());
  socket.on("close", () => client.destroy());
  client.on("upgrade", (response, remote, first) => {
    const accept = response.headers["sec-websocket-accept"];
    if (!accept || socket.destroyed) {
      remote.destroy();
      socket.destroy();
      return;
    }
    const protocol = response.headers["sec-websocket-protocol"];
    socket.write(
      "HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: " +
        accept +
        "\r\n" +
        (protocol ? "Sec-WebSocket-Protocol: " + protocol + "\r\n" : "") +
        "\r\n",
    );
    if (first.length) socket.write(first);
    if (head.length) remote.write(head);
    remote.on("error", () => socket.destroy());
    remote.on("close", () => socket.destroy());
    socket.on("close", () => remote.destroy());
    socket.pipe(remote);
    remote.pipe(socket);
  });
  client.end();
}

export function createPhoneApps(
  list: (onReadError: (id: string, error: unknown) => void) => Promise<readonly PhoneApp[]>,
  resolve: (app: Open) => Promise<Site>,
): PhoneApps {
  let previous: readonly PhoneApp[] = [];
  const leases = new Set<() => void>();
  const channels = new Map<string, () => void>();
  const builds = new Map<string, { files: Site["files"]; views: number }>();
  let disposed = false;
  return {
    async list() {
      const failed = new Set<string>();
      const apps = await list((id, error) => {
        const reason =
          error instanceof Error ? ("code" in error ? error.code : error.name) : "unknown";
        Effect.runSync(Effect.logWarning("Could not read saved phone app", id, reason));
        failed.add(id);
      });
      // Only a failed read can keep a tile. A missing or removed app stays gone.
      const next = [...apps];
      previous.forEach((app, index) => {
        if (failed.has(app.id)) next.splice(index, 0, app);
      });
      previous = next;
      return next;
    },
    async open(input) {
      if (disposed || leases.size >= 16 || !/^[a-f0-9]{40}$/.test(input.channel))
        throw new Error("Phone app unavailable");
      const dir = "/tmp/an-phone-" + input.channel;
      await NodeFSP.mkdir(dir, { mode: 0o700 });
      let release: (() => void) | undefined;
      const connections = new Set<NodeNet.Socket>();
      const server = NodeHttp.createServer();
      const transfer = NodeNet.createServer();
      const close = () => {
        if (!leases.delete(close)) return;
        channels.delete(input.channel);
        release?.();
        clearTimeout(idle);
        clearTimeout(expiry);
        for (const socket of connections) socket.destroy();
        transfer.close();
        server.close(() => void NodeFSP.rm(dir, { recursive: true, force: true }).catch(() => {}));
      };
      let idle = setTimeout(close, 5 * 60 * 1000).unref();
      const expiry = setTimeout(close, 2 * 60 * 60 * 1000).unref();
      leases.add(close);
      channels.set(input.channel, close);
      try {
        const site = await resolve(input);
        if (disposed || !leases.has(close)) {
          site.guest?.release();
          throw new Error("Launcher closed");
        }
        const key = JSON.stringify([input.id, input.version]);
        const build = builds.get(key) ?? { files: site.files, views: 0 };
        build.views++;
        site.files = build.files;
        builds.set(key, build);
        release = () => {
          site.guest?.release();
          if (--build.views === 0) builds.delete(key);
        };
        const track = (socket: NodeNet.Socket) => {
          connections.add(socket);
          clearTimeout(idle);
          socket.on("close", () => {
            connections.delete(socket);
            if (!connections.size && leases.has(close))
              idle = setTimeout(close, 5 * 60 * 1000).unref();
          });
        };
        server.on("connection", track);
        if (!site.guest && !site.posthog) {
          transfer.on("connection", (socket) => {
            track(socket);
            sendFiles(socket, input, site);
          });
          await new Promise<void>((done, fail) => {
            transfer.once("error", fail);
            transfer.listen(dir + "/files", done);
          });
          if (!leases.has(close)) throw new Error("Launcher closed");
        }
        server.on("request", (req, res) => serve(site, req, res));
        const guest = site.guest;
        if (guest) {
          void guest.ended.then(close);
          server.on("upgrade", (req, socket, head) => upgradeGuest(guest, req, socket, head));
        }
        await new Promise<void>((done, fail) => {
          server.once("error", fail);
          server.listen(dir + "/app", done);
        });
      } catch {
        close();
        throw new Error("Cannot open this saved app");
      }
    },
    close(channel) {
      channels.get(channel)?.();
    },
    dispose() {
      disposed = true;
      for (const close of leases) close();
    },
  };
}
