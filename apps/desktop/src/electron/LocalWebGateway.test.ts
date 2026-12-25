// oxlint-disable effecttsgo/node-builtin-import -- Tests the loopback gateway against a stand-in app on a private socket.
import * as NodeFSP from "node:fs/promises";
import * as NodeHttp from "node:http";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { afterEach, expect, it } from "vite-plus/test";
import {
  injectMods,
  LOCAL_WEB_TOKEN_HEADER,
  startLocalWebGateway,
  type LocalWebGatewayOptions,
} from "./LocalWebGateway.ts";
import { modRevision, trackedAssets } from "./localWeb/liveMods.ts";
import type { LocalWebMod } from "./LocalWebManifest.ts";

const token = "test-launch-token";
const mods: LocalWebMod[] = [
  { id: "quick", name: "Quick", description: "", script: "window.quick = 1;" },
  { id: "wide", name: "Wide", description: "", style: "html{font-size:120%}" },
];

interface Seen {
  path: string;
  headers: NodeHttp.IncomingHttpHeaders;
}

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
});

async function app() {
  const seen: Seen[] = [];
  const folder = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "anw-test-"));
  const socket = NodePath.join(folder, "s");
  const server = NodeHttp.createServer((req, res) => {
    seen.push({ path: req.url ?? "", headers: req.headers });
    if (req.url === "/") {
      res.writeHead(200, {
        "Content-Type": "text/html; charset=utf-8",
        ETag: "stock",
        "Set-Cookie": ["session=abc; Path=/", "hidden=secret; Path=/"],
      });
      res.end("<html><head><title>Notes</title></head><body>hi</body></html>");
    } else if (req.url === "/api/ping") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end('{"ok":true}');
    } else {
      res.writeHead(404);
      res.end();
    }
  });
  await new Promise<void>((resolve) => server.listen(socket, resolve));
  cleanups.push(async () => {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
    await NodeFSP.rm(folder, { recursive: true, force: true });
  });
  return { socket, seen };
}

async function gateway(options: Partial<LocalWebGatewayOptions> = {}) {
  const upstream = await app();
  const started = await startLocalWebGateway({
    socket: upstream.socket,
    token,
    mods: () => mods,
    ...options,
  });
  cleanups.push(started.close);
  return { ...upstream, ...started };
}

function requestGateway(
  origin: string,
  path: string,
  headers: Record<string, string>,
  body?: string,
) {
  const url = new URL(origin);
  return new Promise<{ status: number; headers: NodeHttp.IncomingHttpHeaders; body: string }>(
    (resolve, reject) => {
      const request = NodeHttp.request(
        {
          hostname: url.hostname,
          port: url.port,
          path,
          method: body === undefined ? "GET" : "POST",
          headers: { host: url.host, ...headers },
        },
        (response) => {
          const chunks: Buffer[] = [];
          response.on("data", (chunk: Buffer) => chunks.push(chunk));
          response.on("end", () =>
            resolve({
              status: response.statusCode ?? 0,
              headers: response.headers,
              body: Buffer.concat(chunks).toString(),
            }),
          );
        },
      );
      request.on("error", reject);
      request.end(body);
    },
  );
}

function get(origin: string, path: string, headers: Record<string, string> = {}) {
  return requestGateway(origin, path, headers);
}

const authed = { [LOCAL_WEB_TOKEN_HEADER]: token };

it("answers only requests that carry this launch's token, from this origin", async () => {
  const { origin, seen } = await gateway();
  expect((await get(origin, "/api/ping")).status).toBe(403);
  expect((await get(origin, "/api/ping", { [LOCAL_WEB_TOKEN_HEADER]: "other" })).status).toBe(403);
  expect((await get(origin, "/api/ping", { ...authed, host: "evil.test" })).status).toBe(403);
  expect((await get(origin, "/api/ping", { ...authed, origin: "http://evil.test" })).status).toBe(
    403,
  );
  expect(
    (await get(origin, "/api/ping", { ...authed, "sec-fetch-site": "cross-site" })).status,
  ).toBe(403);
  expect(seen).toHaveLength(0);
  const ok = await get(origin, "/api/ping", authed);
  expect(ok.status).toBe(200);
  expect(ok.body).toBe('{"ok":true}');
  // The launch token is the host's, so the app never sees it.
  expect(seen[0]!.headers[LOCAL_WEB_TOKEN_HEADER]).toBeUndefined();
});

it("adds turned-on mods to pages and serves their files from its own origin", async () => {
  const { origin } = await gateway();
  const page = await get(origin, "/", { ...authed, accept: "text/html" });
  expect(page.body).toBe(
    '<html><head><title>Notes</title><script defer src="/__local-web/quick.js"></script><link rel="stylesheet" href="/__local-web/wide.css"></head><body>hi</body></html>',
  );
  expect(page.headers["content-length"]).toBe(String(Buffer.byteLength(page.body)));
  expect(page.headers.etag).toBeUndefined();
  expect((await get(origin, "/__local-web/quick.js", authed)).body).toBe("window.quick = 1;");
  expect((await get(origin, "/__local-web/wide.css", authed)).headers["content-type"]).toContain(
    "text/css",
  );
  expect((await get(origin, "/__local-web/missing.js", authed)).status).toBe(404);
  expect((await get(origin, "/__local-web/quick.js")).status).toBe(403);
});

it("identifies the loaded custom revision without changing the served source", async () => {
  const mod = {
    id: "custom",
    name: "Your changes",
    description: "",
    style: "body{color:red}",
    script: "window.ready = true;",
  };
  const { origin } = await gateway({ mods: () => trackedAssets([mod]) });
  for (const [ext, body] of [
    ["css", mod.style],
    ["js", mod.script],
  ]) {
    const reply = await get(origin, "/__local-web/custom." + ext, authed);
    expect(reply.body).toBe(body);
    expect(reply.headers["server-timing"]).toBe(`mod;desc="${modRevision(mod)}"`);
  }
});

it("leaves pages and the app's own paths untouched when no mod is on", async () => {
  const { origin, seen } = await gateway({ mods: () => [] });
  const page = await get(origin, "/", { ...authed, accept: "text/html" });
  expect(page.body).toBe("<html><head><title>Notes</title></head><body>hi</body></html>");
  expect(page.headers.etag).toBe("stock");
  expect((await get(origin, "/__local-web/quick.js", authed)).status).toBe(404);
  expect(seen.map((entry) => entry.path)).toEqual(["/"]);
});

it("keeps owned cookies away from the page and adds its own credential upstream", async () => {
  const { origin, seen } = await gateway({
    hiddenCookies: ["hidden", "owned"],
    upstreamHeaders: { cookie: "owned=secret-value", "x-extra": "1" },
    mods: () => [],
  });
  const reply = await get(origin, "/", {
    ...authed,
    accept: "text/html",
    cookie: "session=abc; owned=forged; theme=dark",
  });
  expect(seen[0]!.headers.cookie).toBe("session=abc; theme=dark; owned=secret-value");
  expect(seen[0]!.headers["x-extra"]).toBe("1");
  expect(reply.headers["set-cookie"]).toEqual(["session=abc; Path=/"]);
});

it("refuses WebSocket upgrades unless the app asks for them", async () => {
  const { origin } = await gateway();
  const url = new URL(origin);
  const status = await new Promise<string>((resolve) => {
    const request = NodeHttp.request({
      hostname: url.hostname,
      port: url.port,
      headers: { ...authed, host: url.host, connection: "Upgrade", upgrade: "websocket" },
    });
    request.on("upgrade", (_response, reqSocket) => {
      reqSocket.destroy();
      resolve("upgraded");
    });
    request.on("response", (response) => resolve(String(response.statusCode)));
    request.on("error", () => resolve("closed"));
    request.end();
  });
  expect(["403", "closed"]).toContain(status);
});

it("inserts mod tags before the head closes, or at the end of a fragment", () => {
  expect(injectMods("<head></HEAD><body></body>", mods.slice(0, 1))).toBe(
    '<head><script defer src="/__local-web/quick.js"></script></HEAD><body></body>',
  );
  expect(injectMods("<p>fragment</p>", mods.slice(1))).toBe(
    '<p>fragment</p><link rel="stylesheet" href="/__local-web/wide.css">',
  );
  expect(injectMods("<p>x</p>", [])).toBe("<p>x</p>");
});

it("emits an early pageFix without defer before body scripts while keeping mods deferred", () => {
  const html = '<head><title>Graphviz</title></head><body><script src="main.js"></script></body>';
  const result = injectMods(html, [
    { id: "app-fix", name: "", description: "", script: "window.early = 1;", early: true },
    { id: "trace-branch", name: "Trace", description: "", script: "window.mod = 1;" },
  ]);
  expect(result).toContain('<script src="/__local-web/app-fix.js"></script>');
  expect(result).not.toContain('<script defer src="/__local-web/app-fix.js"></script>');
  expect(result).toContain('<script defer src="/__local-web/trace-branch.js"></script>');
  expect(result.indexOf("/__local-web/app-fix.js")).toBeLessThan(result.indexOf('src="main.js"'));
});

it("never lets the browser keep an older copy of a page that mods change", async () => {
  let on: readonly LocalWebMod[] = [];
  const { origin, seen } = await gateway({ mods: () => on });
  const page = { ...authed, accept: "text/html", "if-none-match": "stock" };
  await get(origin, "/", page);
  expect(seen.at(-1)!.headers["if-none-match"]).toBe("stock");
  on = mods;
  const modded = await get(origin, "/", {
    ...page,
    "if-modified-since": "Wed, 16 Dec 2026 00:00:00 GMT",
  });
  expect(seen.at(-1)!.headers["if-none-match"]).toBeUndefined();
  expect(seen.at(-1)!.headers["if-modified-since"]).toBeUndefined();
  expect(modded.headers["cache-control"]).toBe("no-store");
  expect(modded.headers.etag).toBeUndefined();
  expect(modded.body).toContain("/__local-web/quick.js");
});

async function loopbackApp() {
  const seen: Seen[] = [];
  const server = NodeHttp.createServer((req, res) => {
    seen.push({ path: req.url ?? "", headers: req.headers });
    if (req.headers.authorization !== "Bearer upstream-secret") {
      res.writeHead(401);
      res.end("unauthorized");
      return;
    }
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
    res.end("<html><head><title>Loopback</title></head><body>ok</body></html>");
  });
  server.on("upgrade", (req, socket) => {
    seen.push({ path: req.url ?? "", headers: req.headers });
    if (req.headers.authorization !== "Bearer upstream-secret") {
      socket.end("HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n");
      return;
    }
    socket.write(
      "HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\r\n",
    );
    socket.end();
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("expected tcp port");
  cleanups.push(async () => {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  });
  return { port: address.port, seen };
}

it("proxies authenticated loopback upstreams while keeping origin, host, token and upgrade checks strict", async () => {
  const upstream = await loopbackApp();
  const started = await startLocalWebGateway({
    upstreamPort: upstream.port,
    token,
    upstreamHeaders: { authorization: "Bearer upstream-secret" },
    websockets: true,
    mods: () => mods.slice(0, 1),
  });
  cleanups.push(started.close);

  expect((await get(started.origin, "/")).status).toBe(403);
  expect((await get(started.origin, "/", { ...authed, host: "evil.test" })).status).toBe(403);
  expect((await get(started.origin, "/", { ...authed, origin: "http://evil.test" })).status).toBe(
    403,
  );
  expect(
    (await get(started.origin, "/", { ...authed, "sec-fetch-site": "cross-site" })).status,
  ).toBe(403);
  expect(upstream.seen).toHaveLength(0);

  const ok = await get(started.origin, "/", {
    ...authed,
    origin: started.origin,
    accept: "text/html",
  });
  expect(ok.status).toBe(200);
  expect(ok.body).toContain('<script defer src="/__local-web/quick.js">');
  expect(upstream.seen[0]!.headers.authorization).toBe("Bearer upstream-secret");
  expect(upstream.seen[0]!.headers[LOCAL_WEB_TOKEN_HEADER]).toBeUndefined();
  expect(upstream.seen[0]!.headers.origin).toBe(started.origin);

  const url = new URL(started.origin);
  const upgraded = await new Promise<string>((resolve) => {
    const request = NodeHttp.request({
      hostname: url.hostname,
      port: url.port,
      path: "/ws",
      headers: {
        ...authed,
        host: url.host,
        origin: started.origin,
        connection: "Upgrade",
        upgrade: "websocket",
      },
    });
    request.on("upgrade", (_response, reqSocket) => {
      reqSocket.destroy();
      resolve("upgraded");
    });
    request.on("response", (response) => resolve(String(response.statusCode)));
    request.on("error", () => resolve("closed"));
    request.end();
  });
  expect(upgraded).toBe("upgraded");
  expect(upstream.seen[1]!.headers.authorization).toBe("Bearer upstream-secret");
  expect(upstream.seen[1]!.headers.origin).toBe(started.origin);
});

it("refuses missing, ambiguous or invalid upstream targets", async () => {
  await expect(startLocalWebGateway({ token })).rejects.toThrow(
    "Choose either a private socket or a loopback port.",
  );
  await expect(
    startLocalWebGateway({ socket: "/tmp/a", upstreamPort: 8080, token }),
  ).rejects.toThrow("Choose either a private socket or a loopback port.");
  await expect(startLocalWebGateway({ upstreamPort: 0, token })).rejects.toThrow(
    "Invalid upstream loopback port.",
  );
});

it("only takes bounded, same-origin code drafts for an opted-in host", async () => {
  const received: string[] = [];
  const { origin, seen } = await gateway({
    onCodeEvent: (body, action) => {
      received.push(action + body);
      return true;
    },
  });
  const send = async (url: string, body: string, sender = url, event = "draft") => {
    const result = await requestGateway(
      url,
      "/__local-web/code-" + event,
      {
        ...authed,
        origin: sender,
        "content-type": "application/json",
      },
      body,
    );
    return result.status;
  };
  expect(await send((await gateway()).origin, "{}")).toBe(404);
  expect(await send(origin, "{}", "https://example.org")).toBe(403);
  expect(await send(origin, "x".repeat(8001))).toBe(413);
  const draft = JSON.stringify({ location: "hello.ts:1", code: "世界", question: "Explain" });
  expect(await send(origin, draft)).toBe(204);
  expect(await send(origin, "{}", "https://example.org", "theme")).toBe(403);
  expect(await send(origin, "{}", origin, "theme")).toBe(204);
  expect(received).toEqual(["inline" + draft, "theme{}"]);
  expect(seen).toEqual([]);
});

it("maps only the selected JSON GET and preserves the original response when verification fails", async () => {
  const calls: unknown[] = [];
  const { origin } = await gateway({
    jsonGet: {
      path: "/api/ping",
      map: async (value) => {
        calls.push(value);
        if (calls.length > 1) throw new Error("File no longer readable");
        return { generation: 4 };
      },
    },
  });
  const saved = await get(origin, "/api/ping", authed);
  expect(JSON.parse(saved.body)).toEqual({ generation: 4 });
  expect(saved.headers["cache-control"]).toBe("no-store");
  expect((await requestGateway(origin, "/api/ping", authed, "{}")).body).toBe('{"ok":true}');
  expect((await get(origin, "/api/ping", authed)).body).toBe('{"ok":true}');
  expect(calls).toEqual([{ ok: true }, { ok: true }]);
});
