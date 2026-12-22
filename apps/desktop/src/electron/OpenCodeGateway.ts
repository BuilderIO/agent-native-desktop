// oxlint-disable effecttsgo/node-builtin-import -- Loopback gateway in front of the pinned OpenCode server: it adds the server credential, so the page never holds it, and serves a kept frontend edition. Only this launch's host-held token opens it.
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodeHttp from "node:http";
import type * as NodeNet from "node:net";
import * as NodePath from "node:path";

const MIME_TYPES = new Map<string, string>([
  [".html", "text/html; charset=utf-8"],
  [".js", "text/javascript; charset=utf-8"],
  [".mjs", "text/javascript; charset=utf-8"],
  [".css", "text/css; charset=utf-8"],
  [".svg", "image/svg+xml"],
  [".png", "image/png"],
  [".jpg", "image/jpeg"],
  [".jpeg", "image/jpeg"],
  [".webp", "image/webp"],
  [".ico", "image/x-icon"],
  [".json", "application/json; charset=utf-8"],
  [".webmanifest", "application/manifest+json; charset=utf-8"],
  [".txt", "text/plain; charset=utf-8"],
  [".woff", "font/woff"],
  [".woff2", "font/woff2"],
  [".wasm", "application/wasm"],
]);

// The server answers these itself. Every other path is its web app.
function isServerPath(pathname: string) {
  return (
    pathname === "/api" ||
    pathname.startsWith("/api/") ||
    pathname.startsWith("/auth/") ||
    pathname === "/openapi.json"
  );
}

// A cached service worker would keep serving the previous build after Keep or Roll back.
function isServiceWorker(pathname: string) {
  return /^\/(?:sw|registerSW|workbox-[\w-]+)\.js$/.test(pathname);
}

function csp(hash: string) {
  return `default-src 'self'; script-src 'self' 'wasm-unsafe-eval'${hash ? ` 'sha256-${hash}'` : ""}; style-src 'self' 'unsafe-inline'; img-src 'self' data: https: blob:; font-src 'self' data:; media-src 'self' data: blob:; connect-src * data: blob:; worker-src 'self' blob:; frame-src 'self' blob:; object-src 'self' blob:`;
}

export function htmlPolicy(html: string) {
  const match =
    /<script\b(?![^>]*\bsrc\s*=)[^>]*\bid=(["'])oc-theme-preload-script\1[^>]*>([\s\S]*?)<\/script>/i.exec(
      html,
    );
  return csp(match ? NodeCrypto.createHash("sha256").update(match[2]!).digest("base64") : "");
}

export interface OpenCodeGateway {
  readonly origin: string;
  readonly url: string;
  readonly close: () => Promise<void>;
}

export interface OpenCodeGatewayOptions {
  readonly upstream: string;
  readonly password: string;
  // Authorizes every request and socket. The host adds it outside the page, so no other local process can use the server credential.
  readonly token: string;
  readonly port?: number;
  readonly dist?: string;
}

export const OPEN_CODE_TOKEN_HEADER = "x-agent-native-launch";

const text = { "Content-Type": "text/plain; charset=utf-8" };

function sameOrigin(value: string | undefined, origin: string) {
  return value === undefined || value === origin;
}

export async function startOpenCodeGateway(
  options: OpenCodeGatewayOptions,
): Promise<OpenCodeGateway> {
  const upstream = new URL(options.upstream);
  if (upstream.protocol !== "http:" || upstream.hostname !== "127.0.0.1" || !upstream.port)
    throw new Error("Invalid OpenCode upstream origin.");
  const upstreamOrigin = upstream.origin;
  const authorization = `Basic ${Buffer.from(`opencode:${options.password}`).toString("base64")}`;
  if (!options.token) throw new Error("Invalid OpenCode gateway token.");
  const token = NodeCrypto.createHash("sha256").update(options.token).digest();
  const root = options.dist ? await NodeFSP.realpath(options.dist) : undefined;
  if (root) {
    const index = await NodeFSP.lstat(NodePath.join(root, "index.html"));
    if (!index.isFile() || index.isSymbolicLink()) throw new Error("Invalid OpenCode edition.");
  }

  let origin = "";
  const sockets = new Set<NodeNet.Socket>();

  function upstreamHeaders(headers: NodeHttp.IncomingHttpHeaders) {
    const out: NodeHttp.OutgoingHttpHeaders = {};
    for (const [key, value] of Object.entries(headers)) {
      if (value === undefined) continue;
      const name = key.toLowerCase();
      if (
        name === "authorization" ||
        name === OPEN_CODE_TOKEN_HEADER ||
        name === "cookie" ||
        name === "forwarded" ||
        name.startsWith("x-forwarded-")
      )
        continue;
      if (name === "origin" && value === origin) out.origin = upstreamOrigin;
      else if (name === "referer" && typeof value === "string" && value.startsWith(origin))
        out.referer = upstreamOrigin + value.slice(origin.length);
      else out[name] = value;
    }
    out.host = upstream.host;
    out.authorization = authorization;
    return out;
  }

  function allowed(req: NodeHttp.IncomingMessage) {
    const presented = req.headers[OPEN_CODE_TOKEN_HEADER];
    if (
      typeof presented !== "string" ||
      !NodeCrypto.timingSafeEqual(NodeCrypto.createHash("sha256").update(presented).digest(), token)
    )
      return false;
    if (req.headers.host?.toLowerCase() !== new URL(origin).host) return false;
    if (!sameOrigin(req.headers.origin, origin)) return false;
    const site = req.headers["sec-fetch-site"];
    return !site || site === "same-origin" || site === "none";
  }

  function reply(res: NodeHttp.ServerResponse, status: number, body: string) {
    res.writeHead(status, text);
    res.end(body);
  }

  async function serveEdition(
    req: NodeHttp.IncomingMessage,
    res: NodeHttp.ServerResponse,
    pathname: string,
  ) {
    if (!root) return false;
    const method = req.method ?? "GET";
    if (method !== "GET" && method !== "HEAD") {
      reply(res, 405, "method not allowed");
      return true;
    }
    let key: string;
    try {
      key = decodeURIComponent(pathname).replace(/^\/+/, "");
    } catch {
      reply(res, 400, "bad request");
      return true;
    }
    const parts = key.split("/");
    const unsafe =
      key.includes("\0") ||
      key.includes("\\") ||
      parts.some((part) => part === ".." || part === ".");
    let file: string | undefined;
    if (!unsafe && key) {
      const candidate = NodePath.resolve(root, key);
      const info = await NodeFSP.lstat(candidate).catch(() => undefined);
      const real = info?.isFile()
        ? await NodeFSP.realpath(candidate).catch(() => undefined)
        : undefined;
      if (real && real === candidate && real.startsWith(root + NodePath.sep)) file = real;
    }
    if (!file && (unsafe || key.startsWith("_assets/") || key.startsWith("icons/"))) {
      res.writeHead(404, { "Cache-Control": "no-store" });
      res.end();
      return true;
    }
    const target = file ?? NodePath.join(root, "index.html");
    const body = await NodeFSP.readFile(target);
    const html = !file || NodePath.basename(file) === "index.html";
    const type =
      MIME_TYPES.get(NodePath.extname(target).toLowerCase()) ?? "application/octet-stream";
    res.writeHead(200, {
      "Content-Type": type,
      "Cache-Control": html ? "no-cache" : "public, max-age=31536000, immutable",
      "Content-Security-Policy": html ? htmlPolicy(body.toString("utf8")) : csp(""),
      "X-Content-Type-Options": "nosniff",
    });
    if (method === "HEAD") res.end();
    else res.end(body);
    return true;
  }

  function proxy(req: NodeHttp.IncomingMessage, res: NodeHttp.ServerResponse) {
    const request = NodeHttp.request(
      {
        hostname: upstream.hostname,
        port: upstream.port,
        method: req.method,
        path: req.url,
        headers: upstreamHeaders(req.headers),
      },
      (response) => {
        const headers = { ...response.headers };
        if (typeof headers.location === "string" && headers.location.startsWith(upstreamOrigin))
          headers.location = origin + headers.location.slice(upstreamOrigin.length);
        res.writeHead(response.statusCode ?? 502, headers);
        response.pipe(res);
      },
    );
    request.on("error", () => {
      if (!res.headersSent) res.writeHead(502, text);
      res.end("bad gateway");
    });
    res.on("close", () => {
      if (!res.writableEnded) request.destroy();
    });
    req.pipe(request);
  }

  const server = NodeHttp.createServer((req, res) => {
    void (async () => {
      try {
        if (!allowed(req)) return reply(res, 403, "forbidden");
        const url = new URL(req.url ?? "/", origin);
        if (req.url?.startsWith("//")) return reply(res, 404, "not found");
        if (isServiceWorker(url.pathname)) return reply(res, 404, "not found");
        if (!isServerPath(url.pathname) && (await serveEdition(req, res, url.pathname))) return;
        proxy(req, res);
      } catch {
        if (!res.headersSent) res.writeHead(500, text);
        res.end();
      }
    })();
  });

  server.on("upgrade", (req, socket, head) => {
    const url = URL.parse(req.url ?? "", origin);
    if (!allowed(req) || !url || !isServerPath(url.pathname)) {
      socket.end("HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n");
      return;
    }
    const request = NodeHttp.request({
      hostname: upstream.hostname,
      port: upstream.port,
      method: req.method,
      path: req.url,
      headers: upstreamHeaders(req.headers),
    });
    const fail = () => socket.destroy();
    request.on("response", (response) => {
      if (!socket.destroyed) {
        socket.write(
          `HTTP/1.1 ${response.statusCode} ${response.statusMessage}\r\n` +
            Object.entries(response.headers)
              .flatMap(([key, value]) =>
                (Array.isArray(value) ? value : [value]).map((one) => `${key}: ${one}`),
              )
              .join("\r\n") +
            "\r\n\r\n",
        );
      }
      response.pipe(socket);
    });
    request.on("upgrade", (response, upstreamSocket, upstreamHead) => {
      const lines = [`HTTP/1.1 101 ${response.statusMessage ?? "Switching Protocols"}`];
      for (let index = 0; index < response.rawHeaders.length; index += 2)
        lines.push(`${response.rawHeaders[index]}: ${response.rawHeaders[index + 1]}`);
      socket.write(lines.join("\r\n") + "\r\n\r\n");
      if (upstreamHead.length) socket.write(upstreamHead);
      if (head.length) upstreamSocket.write(head);
      upstreamSocket.pipe(socket);
      socket.pipe(upstreamSocket);
      upstreamSocket.on("error", fail);
      socket.on("error", () => upstreamSocket.destroy());
      socket.on("close", () => upstreamSocket.destroy());
      upstreamSocket.on("close", () => socket.destroy());
    });
    request.on("error", fail);
    request.end();
  });

  server.on("connection", (socket) => {
    sockets.add(socket);
    socket.once("close", () => sockets.delete(socket));
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(options.port ?? 0, "127.0.0.1", () => resolve());
  });
  const address = server.address();
  if (!address || typeof address === "string") {
    server.close();
    throw new Error("Could not bind the OpenCode gateway.");
  }
  origin = `http://127.0.0.1:${address.port}`;

  let closing: Promise<void> | undefined;
  return {
    origin,
    url: origin + "/",
    close: () =>
      (closing ??= new Promise<void>((resolve) => {
        for (const socket of sockets) socket.destroy();
        server.close(() => resolve());
      })),
  };
}
