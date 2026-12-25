// oxlint-disable effecttsgo/node-builtin-import -- Loopback gateway in front of a local web app's private Unix socket. Only this launch's host-held token opens it, and it adds the mods the person turned on.
import * as NodeCrypto from "node:crypto";
import * as NodeHttp from "node:http";
import type * as NodeNet from "node:net";
import { modRevision } from "./localWeb/liveMods.ts";
import type { LocalWebMod } from "./LocalWebManifest.ts";

export const LOCAL_WEB_TOKEN_HEADER = "x-agent-native-launch";
const LOCAL_WEB_MOD_PREFIX = "/__local-web/";

export type LocalWebGatewayMod = LocalWebMod & { readonly early?: boolean };

export interface LocalWebGatewayOptions {
  readonly staticFile?: (
    pathname: string,
  ) => Promise<{ type: string; data: Uint8Array } | undefined>;
  readonly socket?: string;
  readonly upstreamPort?: number;
  // Authorizes every request and socket. The host adds it outside the page, so no other local process can reach the app.
  readonly token: string;
  readonly port?: number;
  readonly upstreamHeaders?: Readonly<Record<string, string>>;
  readonly websockets?: boolean;
  // Adapt one exact JSON read without intercepting writes or buffering unrelated requests.
  readonly jsonGet?: {
    readonly path: string;
    readonly map: (value: unknown) => Promise<unknown>;
  };
  // Cookies the gateway owns: the page neither sends nor receives them.
  readonly hiddenCookies?: readonly string[];
  readonly onCodeEvent?: (selection: string, action: "inline" | "theme") => boolean;
  // Read on every page load, so turning a mod on or off applies at the next reload.
  readonly mods?: () => readonly LocalWebGatewayMod[];
}

interface LocalWebGateway {
  readonly origin: string;
  readonly url: string;
  readonly close: () => Promise<void>;
}

const text = { "Content-Type": "text/plain; charset=utf-8" };
const hopByHop = new Set(["connection", "keep-alive", "transfer-encoding", "upgrade", "te"]);

function modTags(mods: readonly LocalWebGatewayMod[]) {
  return mods
    .flatMap((mod) => [
      ...(mod.style ? [`<link rel="stylesheet" href="${LOCAL_WEB_MOD_PREFIX}${mod.id}.css">`] : []),
      ...(mod.script
        ? [
            mod.early
              ? `<script src="${LOCAL_WEB_MOD_PREFIX}${mod.id}.js"></script>`
              : `<script defer src="${LOCAL_WEB_MOD_PREFIX}${mod.id}.js"></script>`,
          ]
        : []),
    ])
    .join("");
}

export function injectMods(html: string, mods: readonly LocalWebGatewayMod[]) {
  const tags = modTags(mods);
  if (!tags) return html;
  const head = /<\/head\s*>/i.exec(html);
  if (head) return html.slice(0, head.index) + tags + html.slice(head.index);
  return html + tags;
}

export async function startLocalWebGateway(
  options: LocalWebGatewayOptions,
): Promise<LocalWebGateway> {
  if (!options.token) throw new Error("Invalid gateway token.");
  const hasSocket = typeof options.socket === "string" && options.socket.length > 0;
  const hasPort = options.upstreamPort !== undefined;
  if (options.staticFile ? hasSocket || hasPort || options.websockets : hasSocket === hasPort)
    throw new Error("Choose either a private socket or a loopback port.");
  if (
    hasPort &&
    (!Number.isInteger(options.upstreamPort) ||
      options.upstreamPort! < 1 ||
      options.upstreamPort! > 65535)
  )
    throw new Error("Invalid upstream loopback port.");
  const upstreamTarget = hasSocket
    ? { socketPath: options.socket! }
    : { hostname: "127.0.0.1", port: options.upstreamPort! };
  const token = NodeCrypto.createHash("sha256").update(options.token).digest();
  const sockets = new Set<NodeNet.Socket>();
  const extra = options.upstreamHeaders ?? {};
  const hidden = new Set(options.hiddenCookies ?? []);
  let origin = "";

  // The page's own cookies pass through. Ours replace any cookie of the same name.
  function cookieHeader(page: string | undefined) {
    const kept = (page ?? "")
      .split(";")
      .map((part) => part.trim())
      .filter((part) => part && !hidden.has(part.split("=", 1)[0]!));
    return [...kept, extra.cookie].filter(Boolean).join("; ") || undefined;
  }

  function responseCookies(value: string | string[] | undefined) {
    const list = Array.isArray(value) ? value : value ? [value] : [];
    return list.filter((cookie) => !hidden.has(cookie.split("=", 1)[0]!.trim()));
  }

  function upstreamHeaders(headers: NodeHttp.IncomingHttpHeaders, plain: boolean) {
    const out: NodeHttp.OutgoingHttpHeaders = {};
    for (const [key, value] of Object.entries(headers)) {
      if (value === undefined) continue;
      const name = key.toLowerCase();
      if (
        name === LOCAL_WEB_TOKEN_HEADER ||
        name === "forwarded" ||
        name.startsWith("x-forwarded-") ||
        (plain && name === "accept-encoding")
      )
        continue;
      out[name] = value;
    }
    // Request uncompressed bytes for responses the gateway may rewrite.
    if (plain) out["accept-encoding"] = "identity";
    for (const [name, value] of Object.entries(extra))
      if (name.toLowerCase() !== "cookie") out[name.toLowerCase()] = value;
    const cookie = cookieHeader(headers.cookie);
    if (cookie) out.cookie = cookie;
    return out;
  }

  function allowed(req: NodeHttp.IncomingMessage) {
    const presented = req.headers[LOCAL_WEB_TOKEN_HEADER];
    if (
      typeof presented !== "string" ||
      !NodeCrypto.timingSafeEqual(NodeCrypto.createHash("sha256").update(presented).digest(), token)
    )
      return false;
    if (req.headers.host?.toLowerCase() !== new URL(origin).host) return false;
    const requested = req.headers.origin;
    if (requested !== undefined && requested !== origin) return false;
    const site = req.headers["sec-fetch-site"];
    return !site || site === "same-origin" || site === "none";
  }

  function reply(res: NodeHttp.ServerResponse, status: number, body: string) {
    res.writeHead(status, text);
    res.end(body);
  }

  function receiveCodeEvent(
    action: "inline" | "theme",
    req: NodeHttp.IncomingMessage,
    res: NodeHttp.ServerResponse,
  ) {
    const accept = options.onCodeEvent;
    if (!accept) return reply(res, 404, "not found");
    if (req.method !== "POST") return reply(res, 405, "method not allowed");
    if (req.headers.origin !== origin || req.headers["content-type"] !== "application/json")
      return reply(res, 403, "forbidden");
    let body = "";
    req.setEncoding("utf8");
    req.on("data", (chunk: string) => {
      if (res.writableEnded) return;
      if (body.length + chunk.length > 8000) return reply(res, 413, "too large");
      body += chunk;
    });
    req.on("end", () => {
      if (!res.writableEnded) reply(res, body && accept(body, action) ? 204 : 409, "");
    });
  }

  function serveMod(res: NodeHttp.ServerResponse, pathname: string, method: string) {
    if (method !== "GET" && method !== "HEAD") return reply(res, 405, "method not allowed");
    const match = /^([a-z0-9-]+)\.(css|js)$/.exec(pathname.slice(LOCAL_WEB_MOD_PREFIX.length));
    const mod = match && options.mods?.().find((entry) => entry.id === match[1]);
    const body = match?.[2] === "css" ? mod?.style : mod?.script;
    if (!body) return reply(res, 404, "not found");
    res.writeHead(200, {
      ...(mod?.id === "custom" && { "Server-Timing": `mod;desc="${modRevision(mod)}"` }),
      "Content-Type":
        match?.[2] === "css" ? "text/css; charset=utf-8" : "text/javascript; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
    });
    res.end(method === "HEAD" ? undefined : body);
  }

  function proxy(req: NodeHttp.IncomingMessage, res: NodeHttp.ServerResponse) {
    const wantsPage =
      (req.method === "GET" || req.method === "HEAD") &&
      (req.headers.accept ?? "").includes("text/html");
    const json =
      req.method === "GET" && req.url === options.jsonGet?.path ? options.jsonGet : undefined;
    const headersOut = upstreamHeaders(req.headers, wantsPage || !!json);
    // A page that gets mods is rebuilt on every load. A "not modified" answer would keep the
    // browser's older copy, with or without the mods the person has since changed.
    if (json || (wantsPage && options.mods?.().length))
      for (const name of ["if-modified-since", "if-none-match", "if-range", "range"])
        delete headersOut[name];
    const request = NodeHttp.request(
      {
        ...upstreamTarget,
        method: req.method,
        path: req.url,
        headers: headersOut,
      },
      (response) => {
        const headers = { ...response.headers };
        for (const name of hopByHop) delete headers[name];
        if (headers["set-cookie"]) {
          const cookies = responseCookies(headers["set-cookie"]);
          if (cookies.length) headers["set-cookie"] = cookies;
          else delete headers["set-cookie"];
        }
        const mods = options.mods?.() ?? [];
        const page =
          wantsPage &&
          mods.length > 0 &&
          response.statusCode === 200 &&
          String(headers["content-type"] ?? "").startsWith("text/html");
        const map =
          response.statusCode === 200 &&
          !headers["content-encoding"] &&
          String(headers["content-type"] ?? "").startsWith("application/json")
            ? json?.map
            : undefined;
        if (!page && !map) {
          res.writeHead(response.statusCode ?? 502, headers);
          response.pipe(res);
          return;
        }
        const chunks: Buffer[] = [];
        response.on("data", (chunk: Buffer) => chunks.push(chunk));
        response.once("end", async () => {
          let body = Buffer.concat(chunks);
          if (map) {
            try {
              const value: unknown = JSON.parse(body.toString("utf8"));
              const mapped = await map(value);
              if (mapped !== value) body = Buffer.from(JSON.stringify(mapped));
            } catch {
              // A malformed or unverifiable response must still reach the app unchanged.
            }
          } else {
            body = Buffer.from(injectMods(body.toString("utf8"), mods));
          }
          delete headers.etag;
          delete headers["last-modified"];
          delete headers["accept-ranges"];
          headers["cache-control"] = "no-store";
          headers["content-length"] = String(body.byteLength);
          res.writeHead(200, headers);
          res.end(req.method === "HEAD" ? undefined : body);
        });
        response.once("error", () => res.destroy());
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
    try {
      if (!allowed(req)) return reply(res, 403, "forbidden");
      if (req.url?.startsWith("//")) return reply(res, 404, "not found");
      const pathname = new URL(req.url ?? "/", origin).pathname;
      if (pathname === LOCAL_WEB_MOD_PREFIX + "code-draft")
        return receiveCodeEvent("inline", req, res);
      if (pathname === LOCAL_WEB_MOD_PREFIX + "code-theme")
        return receiveCodeEvent("theme", req, res);
      if (pathname.startsWith(LOCAL_WEB_MOD_PREFIX))
        return serveMod(res, pathname, req.method ?? "GET");
      if (options.staticFile) {
        if (req.method !== "GET" && req.method !== "HEAD")
          return reply(res, 405, "method not allowed");
        if (req.headers["service-worker"]) return reply(res, 403, "forbidden");
        void options
          .staticFile(pathname)
          .then((file) => {
            if (!file) return reply(res, 404, "not found");
            res.writeHead(200, {
              "Content-Type": file.type,
              "Cache-Control": "no-store",
              "X-Content-Type-Options": "nosniff",
              "Content-Security-Policy":
                "default-src 'self' blob: data:; script-src 'self' 'unsafe-inline' 'unsafe-eval' blob:; style-src 'self' 'unsafe-inline'; connect-src 'self' blob: data:; object-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
            });
            res.end(
              req.method === "HEAD"
                ? undefined
                : file.type.startsWith("text/html")
                  ? injectMods(Buffer.from(file.data).toString("utf8"), options.mods?.() ?? [])
                  : file.data,
            );
          })
          .catch(() => reply(res, 500, "could not read editor"));
        return;
      }
      proxy(req, res);
    } catch {
      if (!res.headersSent) res.writeHead(500, text);
      res.end();
    }
  });

  server.on("upgrade", (req, socket, head) => {
    if (!options.websockets || !allowed(req)) {
      socket.end("HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n");
      return;
    }
    const request = NodeHttp.request({
      ...upstreamTarget,
      method: req.method,
      path: req.url,
      headers: upstreamHeaders(req.headers, false),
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
    throw new Error("Could not bind the app gateway.");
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
