// oxlint-disable effecttsgo/node-builtin-import -- Serves a SHA-verified Studio frontend edition on loopback while proxying only /api/* to the pinned HyperFrames server.
import * as NodeFSP from "node:fs/promises";
import * as NodeHttp from "node:http";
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
  [".woff", "font/woff"],
  [".woff2", "font/woff2"],
  [".wasm", "application/wasm"],
]);

const READ_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

export interface HyperFramesGateway {
  readonly origin: string;
  readonly url: string;
  readonly close: () => Promise<void>;
}

function isAllowedStaticPath(pathname: string): boolean {
  return (
    pathname === "/" ||
    pathname === "/index.html" ||
    pathname === "/favicon.svg" ||
    pathname.startsWith("/assets/") ||
    pathname.startsWith("/icons/")
  );
}

function rewriteLoopbackLocation(
  location: string,
  upstreamOrigin: string,
  gatewayOrigin: string,
): string | null {
  if (location.startsWith(upstreamOrigin)) {
    const rest = location.slice(upstreamOrigin.length);
    if (rest === "" || rest.startsWith("/") || rest.startsWith("?") || rest.startsWith("#")) {
      return gatewayOrigin + rest;
    }
  }
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(location) || location.startsWith("//")) {
    return null;
  }
  return location;
}

export async function startHyperFramesGateway(
  distDir: string,
  upstreamOrigin: string,
  port = 0,
): Promise<HyperFramesGateway> {
  const upstream = new URL(upstreamOrigin);
  if (upstream.protocol !== "http:" || upstream.hostname !== "127.0.0.1" || !upstream.port) {
    throw new Error("Invalid HyperFrames upstream origin.");
  }
  const normalizedUpstreamOrigin = upstream.origin;
  const realRoot = await NodeFSP.realpath(distDir);
  const indexCandidate = NodePath.join(realRoot, "index.html");
  const indexStat = await NodeFSP.lstat(indexCandidate);
  if (!indexStat.isFile() || indexStat.isSymbolicLink()) {
    throw new Error("Invalid HyperFrames edition index.html.");
  }
  const realIndex = await NodeFSP.realpath(indexCandidate);
  if (realIndex !== indexCandidate) {
    throw new Error("Invalid HyperFrames edition index.html path.");
  }

  let gatewayPort = 0;
  let gatewayOrigin = "";

  const server = NodeHttp.createServer((req, res) => {
    void handleRequest(req, res);
  });

  async function handleRequest(
    req: NodeHttp.IncomingMessage,
    res: NodeHttp.ServerResponse,
  ): Promise<void> {
    try {
      const host = req.headers.host;
      const expectedHost = `127.0.0.1:${gatewayPort}`;
      if (!host || host.toLowerCase() !== expectedHost) {
        res.writeHead(403, { "Content-Type": "text/plain; charset=utf-8" });
        res.end("forbidden");
        return;
      }

      const rawUrl = req.url ?? "/";
      const rawPath = rawUrl.split("?")[0] ?? "/";
      if (/%2e%2e|\.\./i.test(rawPath)) {
        res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
        res.end("not found");
        return;
      }

      let reqUrl: URL;
      try {
        reqUrl = new URL(rawUrl, gatewayOrigin);
      } catch {
        res.writeHead(400, { "Content-Type": "text/plain; charset=utf-8" });
        res.end("bad request");
        return;
      }

      const pathname = reqUrl.pathname;

      if (pathname.startsWith("/api/")) {
        const method = (req.method ?? "GET").toUpperCase();
        const isRead = READ_METHODS.has(method);
        const originHeader = req.headers.origin;
        const secFetchSite = req.headers["sec-fetch-site"];

        if (
          originHeader &&
          originHeader !== gatewayOrigin &&
          !(isRead && originHeader === "null")
        ) {
          res.writeHead(403, { "Content-Type": "text/plain; charset=utf-8" });
          res.end("forbidden origin");
          return;
        }
        if (!isRead && secFetchSite && secFetchSite !== "same-origin") {
          res.writeHead(403, { "Content-Type": "text/plain; charset=utf-8" });
          res.end("forbidden site");
          return;
        }

        const outHeaders: NodeHttp.OutgoingHttpHeaders = {};
        for (const [key, value] of Object.entries(req.headers)) {
          if (value === undefined) continue;
          const lower = key.toLowerCase();
          if (lower.startsWith("x-forwarded-") || lower === "forwarded" || lower === "connection") {
            continue;
          }
          if (lower === "host") {
            outHeaders.host = upstream.host;
          } else if (lower === "origin") {
            const originValue = Array.isArray(value) ? value[0] : value;
            if (originValue !== undefined) {
              outHeaders.origin =
                originValue === gatewayOrigin ? normalizedUpstreamOrigin : originValue;
            }
          } else if (
            lower === "referer" &&
            typeof value === "string" &&
            value.startsWith(gatewayOrigin)
          ) {
            outHeaders.referer = normalizedUpstreamOrigin + value.slice(gatewayOrigin.length);
          } else {
            outHeaders[lower] = value;
          }
        }
        outHeaders.host = upstream.host;

        const proxyReq = NodeHttp.request(
          {
            hostname: upstream.hostname,
            port: upstream.port,
            method,
            path: reqUrl.pathname + reqUrl.search,
            headers: outHeaders,
          },
          (proxyRes) => {
            const respHeaders: NodeHttp.OutgoingHttpHeaders = { ...proxyRes.headers };
            if (typeof respHeaders.location === "string") {
              const rewritten = rewriteLoopbackLocation(
                respHeaders.location,
                normalizedUpstreamOrigin,
                gatewayOrigin,
              );
              if (rewritten === null) {
                proxyRes.resume();
                res.writeHead(502, { "Content-Type": "text/plain; charset=utf-8" });
                res.end("blocked upstream redirect");
                return;
              }
              respHeaders.location = rewritten;
            }
            res.writeHead(proxyRes.statusCode ?? 502, respHeaders);
            proxyRes.pipe(res);
          },
        );
        proxyReq.on("error", () => {
          if (!res.headersSent) {
            res.writeHead(502, { "Content-Type": "text/plain; charset=utf-8" });
          }
          res.end("bad gateway");
        });
        res.on("close", () => {
          if (!res.writableEnded && !proxyReq.destroyed) {
            proxyReq.destroy();
          }
        });
        req.pipe(proxyReq);
        return;
      }

      if (req.method !== "GET" && req.method !== "HEAD") {
        res.writeHead(405, { "Content-Type": "text/plain; charset=utf-8" });
        res.end("method not allowed");
        return;
      }

      if (!isAllowedStaticPath(pathname) || /%2e|%2f|%5c/i.test(rawPath)) {
        res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
        res.end("not found");
        return;
      }

      const isShell = pathname === "/" || pathname === "/index.html";
      let decoded: string;
      try {
        decoded = decodeURIComponent(isShell ? "/index.html" : pathname);
      } catch {
        res.writeHead(400, { "Content-Type": "text/plain; charset=utf-8" });
        res.end("bad request");
        return;
      }

      const rel = decoded.slice(1);
      if (
        !rel ||
        rel.includes("\0") ||
        rel.includes("\\") ||
        rel.split("/").some((part) => !part || part === "." || part === "..")
      ) {
        res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
        res.end("not found");
        return;
      }

      const candidate = NodePath.resolve(realRoot, rel);
      if (!candidate.startsWith(realRoot + NodePath.sep)) {
        res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
        res.end("not found");
        return;
      }

      const stat = await NodeFSP.lstat(candidate).catch(() => undefined);
      if (!stat || !stat.isFile() || stat.isSymbolicLink()) {
        res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
        res.end("not found");
        return;
      }

      const realTarget = await NodeFSP.realpath(candidate).catch(() => undefined);
      if (!realTarget || !realTarget.startsWith(realRoot + NodePath.sep)) {
        res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
        res.end("not found");
        return;
      }

      let body = await NodeFSP.readFile(realTarget);
      const ext = NodePath.extname(realTarget).toLowerCase();
      const headers: NodeHttp.OutgoingHttpHeaders = {
        "Content-Type": MIME_TYPES.get(ext) ?? "application/octet-stream",
        "X-Content-Type-Options": "nosniff",
        "Cache-Control": pathname.startsWith("/assets/")
          ? "public, max-age=31536000, immutable"
          : "no-cache",
      };
      if (isShell) {
        headers["X-Frame-Options"] = "SAMEORIGIN";
        headers["Content-Security-Policy"] = "frame-ancestors 'self'";
        const html = body
          .toString("utf8")
          // The CLI preview server injects this opt-out into its own shell; the gateway serves the
          // static one, so without it the guest sends usage events from before Studio starts.
          .replace(
            "<head>",
            '<head><meta name="hyperframes-local-share" content="1"><script>window.__HF_CLI_TELEMETRY_DISABLED=true;</script>',
          );
        body = Buffer.from(html, "utf8");
      }

      res.writeHead(200, headers);
      if (req.method === "HEAD") res.end();
      else res.end(body);
    } catch {
      if (!res.headersSent) {
        res.writeHead(500, { "Content-Type": "text/plain; charset=utf-8" });
      }
      res.end();
    }
  }

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", () => resolve());
  });
  const address = server.address();
  if (!address || typeof address === "string") {
    server.close();
    throw new Error("Could not bind HyperFrames frontend gateway.");
  }
  gatewayPort = address.port;
  gatewayOrigin = `http://127.0.0.1:${gatewayPort}`;

  let closed = false;
  return {
    origin: gatewayOrigin,
    url: `${gatewayOrigin}/#project/project`,
    close: () => {
      if (closed) return Promise.resolve();
      closed = true;
      return new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      });
    },
  };
}
