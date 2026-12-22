// oxlint-disable effecttsgo/node-builtin-import -- Tests the loopback gateway against a mock OpenCode server.
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodeHttp from "node:http";
import type * as NodeNet from "node:net";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { afterEach, describe, expect, it } from "vite-plus/test";
import { htmlPolicy, OPEN_CODE_TOKEN_HEADER, startOpenCodeGateway } from "./OpenCodeGateway.ts";

const password = "test-password";
const token = "test-launch-token";
const expected = `Basic ${Buffer.from(`opencode:${password}`).toString("base64")}`;

interface Seen {
  path: string;
  headers: NodeHttp.IncomingHttpHeaders;
  body: string;
}

const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
});

async function upstreamServer() {
  const seen: Seen[] = [];
  const sockets = new Set<NodeNet.Socket>();
  const server = NodeHttp.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => {
      seen.push({
        path: req.url ?? "",
        headers: req.headers,
        body: Buffer.concat(chunks).toString(),
      });
      if (req.headers.authorization !== expected) {
        res.writeHead(401);
        res.end();
      } else if (req.url === "/api/events") {
        res.writeHead(200, { "Content-Type": "text/event-stream" });
        res.write("data: first\n\n");
        // The second event arrives only after the test has read the first.
        server.once("release", () => res.end("data: second\n\n"));
      } else if (req.url === "/api/redirect") {
        res.writeHead(302, { Location: `http://127.0.0.1:${port()}/api/next` });
        res.end();
      } else if (req.url === "/") {
        res.writeHead(200, { "Content-Type": "text/html" });
        res.end("<html>stock</html>");
      } else {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ ok: true }));
      }
    });
  });
  server.on("connection", (socket) => {
    sockets.add(socket);
    socket.once("close", () => sockets.delete(socket));
  });
  server.on("upgrade", (req, socket) => {
    seen.push({ path: req.url ?? "", headers: req.headers, body: "" });
    if (req.headers.authorization !== expected) {
      socket.end("HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n");
      return;
    }
    const accept = NodeCrypto.createHash("sha1")
      .update(String(req.headers["sec-websocket-key"]) + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11")
      .digest("base64");
    socket.write(
      `HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`,
    );
    socket.on("data", (data: Buffer) => {
      const length = data[1]! & 0x7f;
      const mask = data.subarray(2, 6);
      const payload = Buffer.from(
        data.subarray(6, 6 + length).map((byte, i) => byte ^ mask[i % 4]!),
      );
      socket.write(Buffer.concat([Buffer.from([0x81, length]), payload]));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = () => (server.address() as NodeNet.AddressInfo).port;
  cleanups.push(
    () =>
      new Promise<void>((resolve) => {
        for (const socket of sockets) socket.destroy();
        server.close(() => resolve());
      }),
  );
  return {
    seen,
    port: port(),
    origin: `http://127.0.0.1:${port()}`,
    release: () => server.emit("release"),
  };
}

function request(
  port: number,
  options: {
    method?: string;
    path: string;
    headers?: NodeHttp.OutgoingHttpHeaders;
    body?: string;
    anonymous?: boolean;
  },
) {
  return new Promise<{ status: number; headers: NodeHttp.IncomingHttpHeaders; body: string }>(
    (resolve, reject) => {
      const req = NodeHttp.request(
        {
          hostname: "127.0.0.1",
          port,
          method: options.method ?? "GET",
          path: options.path,
          headers: options.anonymous
            ? options.headers
            : { [OPEN_CODE_TOKEN_HEADER]: token, ...options.headers },
        },
        (res) => {
          const chunks: Buffer[] = [];
          res.on("data", (chunk: Buffer) => chunks.push(chunk));
          res.on("end", () =>
            resolve({
              status: res.statusCode ?? 0,
              headers: res.headers,
              body: Buffer.concat(chunks).toString(),
            }),
          );
        },
      );
      req.on("error", reject);
      if (options.body) req.write(options.body);
      req.end();
    },
  );
}

async function gateway(dist?: string) {
  const upstream = await upstreamServer();
  const started = await startOpenCodeGateway({
    upstream: upstream.origin,
    password,
    token,
    ...(dist ? { dist } : {}),
  });
  cleanups.push(() => started.close());
  return { ...upstream, gateway: started, gatewayPort: Number(new URL(started.origin).port) };
}

async function edition() {
  const root = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "oc-gateway-"));
  cleanups.push(() => NodeFSP.rm(root, { recursive: true, force: true }));
  const dist = NodePath.join(root, "dist");
  await NodeFSP.mkdir(NodePath.join(dist, "_assets"), { recursive: true });
  await NodeFSP.mkdir(NodePath.join(dist, "icons"));
  await NodeFSP.writeFile(
    NodePath.join(dist, "index.html"),
    '<html><script id="oc-theme-preload-script">window.theme=1</script>edited</html>',
  );
  await NodeFSP.writeFile(NodePath.join(dist, "_assets/app.js"), "console.log(1)");
  await NodeFSP.writeFile(NodePath.join(root, "secret.txt"), "do-not-leak");
  await NodeFSP.symlink(NodePath.join(root, "secret.txt"), NodePath.join(dist, "icons/leak.txt"));
  return dist;
}

describe("startOpenCodeGateway", () => {
  it("adds the server credential and drops any the page sends", async () => {
    const { gatewayPort, seen, gateway: started } = await gateway();
    const reply = await request(gatewayPort, {
      path: "/api/session",
      headers: { authorization: "Basic attacker", cookie: "a=b", origin: started.origin },
    });
    expect(reply.status).toBe(200);
    expect(seen.at(-1)?.headers.authorization).toBe(expected);
    expect(seen.at(-1)?.headers.cookie).toBeUndefined();
    expect(JSON.stringify(reply.headers)).not.toContain(password);
  });

  it("serves nothing and forwards nothing without this launch's token", async () => {
    const { gatewayPort, seen, gateway: started } = await gateway(await edition());
    const before = seen.length;
    const wrong = { [OPEN_CODE_TOKEN_HEADER]: "another-launch" };
    // A local process that sends no Origin, a right Host or even the page's own Origin still gets nothing.
    for (const headers of [
      {},
      wrong,
      { origin: started.origin },
      { ...wrong, origin: started.origin, "sec-fetch-site": "same-origin" },
      { [OPEN_CODE_TOKEN_HEADER]: "" },
      { [OPEN_CODE_TOKEN_HEADER]: [token, token] },
    ])
      for (const path of ["/api/session", "/", "/_assets/app.js", "/session/abc"])
        expect((await request(gatewayPort, { path, headers, anonymous: true })).status).toBe(403);
    expect(
      (await request(gatewayPort, { method: "POST", path: "/api/session", anonymous: true }))
        .status,
    ).toBe(403);
    expect(seen).toHaveLength(before);
  });

  it("refuses a socket without the token and never reaches the server", async () => {
    const { gatewayPort, seen } = await gateway();
    const before = seen.length;
    for (const headers of [{}, { [OPEN_CODE_TOKEN_HEADER]: "another-launch" }]) {
      const status = await new Promise<number>((resolve, reject) => {
        const req = NodeHttp.request({
          hostname: "127.0.0.1",
          port: gatewayPort,
          path: "/api/experimental/persistent-pty/p1/connect",
          headers: {
            connection: "Upgrade",
            upgrade: "websocket",
            "sec-websocket-version": "13",
            "sec-websocket-key": NodeCrypto.randomBytes(16).toString("base64"),
            ...headers,
          },
        });
        req.on("upgrade", () => resolve(101));
        req.on("response", (res) => resolve(res.statusCode ?? 0));
        req.on("error", reject);
        req.end();
      });
      expect(status).toBe(403);
    }
    expect(seen).toHaveLength(before);
  });

  it("keeps the token away from the server", async () => {
    const { gatewayPort, seen } = await gateway();
    await request(gatewayPort, { path: "/api/session" });
    expect(JSON.stringify(seen.at(-1)?.headers)).not.toContain(token);
  });

  it("binds the requested port and refuses to share it", async () => {
    const upstream = await upstreamServer();
    const first = await startOpenCodeGateway({ upstream: upstream.origin, password, token });
    cleanups.push(() => first.close());
    const port = Number(new URL(first.origin).port);
    await first.close();
    const again = await startOpenCodeGateway({
      upstream: upstream.origin,
      password,
      token,
      port,
    });
    cleanups.push(() => again.close());
    expect(again.origin).toBe(first.origin);
    await expect(
      startOpenCodeGateway({ upstream: upstream.origin, password, token, port }),
    ).rejects.toMatchObject({ code: "EADDRINUSE" });
  });

  it("refuses wrong hosts, foreign origins and cross-site fetches", async () => {
    const { gatewayPort, seen, gateway: started } = await gateway();
    const before = seen.length;
    for (const headers of [
      { host: "evil.test" },
      { host: `localhost:${gatewayPort}` },
      { origin: "http://evil.test" },
      { "sec-fetch-site": "same-site" },
      { "sec-fetch-site": "cross-site" },
    ])
      expect((await request(gatewayPort, { path: "/api/session", headers })).status).toBe(403);
    expect(seen).toHaveLength(before);
    expect(
      (await request(gatewayPort, { path: "/api/session", headers: { origin: started.origin } }))
        .status,
    ).toBe(200);
  });

  it("maps the page's origin to the server's and forwards request bodies", async () => {
    const { gatewayPort, seen, gateway: started, origin } = await gateway();
    await request(gatewayPort, {
      method: "POST",
      path: "/api/session",
      headers: {
        origin: started.origin,
        referer: `${started.origin}/x`,
        "sec-fetch-site": "same-origin",
      },
      body: '{"title":"t"}',
    });
    const last = seen.at(-1)!;
    expect(last.body).toBe('{"title":"t"}');
    expect(last.headers.origin).toBe(origin);
    expect(last.headers.referer).toBe(`${origin}/x`);
    expect(last.headers.host).toBe(new URL(origin).host);
  });

  it("rewrites redirects to the server so they stay on the gateway", async () => {
    const { gatewayPort, gateway: started } = await gateway();
    const reply = await request(gatewayPort, { path: "/api/redirect" });
    expect(reply.headers.location).toBe(`${started.origin}/api/next`);
  });

  it("streams server events without buffering", async () => {
    const { gatewayPort, release } = await gateway();
    const first = Promise.withResolvers<string>();
    const done = Promise.withResolvers<string>();
    const req = NodeHttp.get(
      {
        hostname: "127.0.0.1",
        port: gatewayPort,
        path: "/api/events",
        headers: { [OPEN_CODE_TOKEN_HEADER]: token },
      },
      (res) => {
        let text = "";
        res.on("data", (chunk: Buffer) => {
          text += chunk.toString();
          if (text.includes("first")) first.resolve(text);
        });
        res.on("end", () => done.resolve(text));
      },
    );
    cleanups.push(() => {
      req.destroy();
    });
    expect(await first.promise).toBe("data: first\n\n");
    release();
    expect(await done.promise).toContain("second");
  });

  it("tunnels WebSockets for server paths with the credential and refuses the rest", async () => {
    const { gatewayPort, seen } = await gateway();
    const socket = new WebSocket(
      `ws://127.0.0.1:${gatewayPort}/api/experimental/persistent-pty/p1/connect`,
      { headers: { [OPEN_CODE_TOKEN_HEADER]: token } } as unknown as string[],
    );
    cleanups.push(() => socket.close());
    const reply = Promise.withResolvers<string>();
    socket.addEventListener("message", (event) => reply.resolve(String(event.data)));
    socket.addEventListener("error", () => reply.reject(new Error("socket error")));
    socket.addEventListener("open", () => socket.send("ping"));
    expect(await reply.promise).toBe("ping");
    expect(seen.at(-1)?.headers.authorization).toBe(expected);
    const rejected = Promise.withResolvers<string>();
    const other = new WebSocket(`ws://127.0.0.1:${gatewayPort}/not-an-api-path`, {
      headers: { [OPEN_CODE_TOKEN_HEADER]: token },
    } as unknown as string[]);
    other.addEventListener("error", () => rejected.resolve("refused"));
    other.addEventListener("open", () => rejected.resolve("opened"));
    expect(await rejected.promise).toBe("refused");
  });

  it("never serves a service worker that could outlive an edition", async () => {
    const { gatewayPort, seen } = await gateway();
    const before = seen.length;
    for (const path of ["/sw.js", "/registerSW.js", "/workbox-abc123.js"])
      expect((await request(gatewayPort, { path })).status).toBe(404);
    expect(seen).toHaveLength(before);
  });

  it("serves the stock app from the server when no edition is kept", async () => {
    const { gatewayPort } = await gateway();
    expect((await request(gatewayPort, { path: "/" })).body).toBe("<html>stock</html>");
  });

  describe("with a kept edition", () => {
    it("serves edition files and falls back to its index for app routes", async () => {
      const { gatewayPort, seen } = await gateway(await edition());
      const before = seen.length;
      const asset = await request(gatewayPort, { path: "/_assets/app.js" });
      expect(asset.body).toBe("console.log(1)");
      expect(asset.headers["cache-control"]).toContain("immutable");
      const route = await request(gatewayPort, { path: "/session/abc" });
      expect(route.body).toContain("edited");
      expect(route.headers["cache-control"]).toBe("no-cache");
      expect(route.headers["content-security-policy"]).toBe(htmlPolicy(route.body));
      expect(seen).toHaveLength(before);
    });

    it("hashes the inline theme script exactly as the stock server does", () => {
      const hash = NodeCrypto.createHash("sha256").update("window.theme=1").digest("base64");
      expect(htmlPolicy('<script id="oc-theme-preload-script">window.theme=1</script>')).toContain(
        `'sha256-${hash}'`,
      );
      expect(htmlPolicy("<html></html>")).not.toContain("sha256-");
    });

    it("keeps server paths on the server and refuses escapes and writes", async () => {
      const { gatewayPort, seen } = await gateway(await edition());
      expect((await request(gatewayPort, { path: "/api/session" })).body).toBe('{"ok":true}');
      expect(seen.at(-1)?.path).toBe("/api/session");
      for (const path of ["/icons/leak.txt", "/icons/missing.png"])
        expect((await request(gatewayPort, { path })).status).toBe(404);
      // The URL parser collapses dot segments, so these reach the app shell, never the folder above.
      for (const path of [
        "/_assets/%2e%2e/%2e%2e/secret.txt",
        "/%2e%2e/secret.txt",
        "/..%2fsecret.txt",
      ])
        expect((await request(gatewayPort, { path })).body).not.toContain("do-not-leak");
      expect((await request(gatewayPort, { method: "POST", path: "/anything" })).status).toBe(405);
    });

    it("rejects an edition whose index is missing", async () => {
      const root = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "oc-gateway-"));
      cleanups.push(() => NodeFSP.rm(root, { recursive: true, force: true }));
      await expect(
        startOpenCodeGateway({ upstream: "http://127.0.0.1:1234", password, token, dist: root }),
      ).rejects.toThrow();
    });
  });

  it("accepts only a loopback upstream", async () => {
    for (const upstream of ["http://example.com:80", "https://127.0.0.1:443", "http://127.0.0.1"])
      await expect(startOpenCodeGateway({ upstream, password, token })).rejects.toThrow(
        "Invalid OpenCode upstream origin.",
      );
  });
});
