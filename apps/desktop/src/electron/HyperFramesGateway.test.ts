// oxlint-disable effecttsgo/node-builtin-import -- Tests loopback HTTP gateway isolation against a mock upstream server.
import * as NodeFSP from "node:fs/promises";
import * as NodeHttp from "node:http";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { describe, expect, it } from "vite-plus/test";
import { startHyperFramesGateway } from "./HyperFramesGateway.ts";

function rawRequest(
  port: number,
  options: {
    method?: string;
    path: string;
    headers?: NodeHttp.OutgoingHttpHeaders;
    body?: string;
  },
): Promise<{ status: number; headers: NodeHttp.IncomingHttpHeaders; body: string }> {
  return new Promise((resolve, reject) => {
    const req = NodeHttp.request(
      {
        hostname: "127.0.0.1",
        port,
        method: options.method ?? "GET",
        path: options.path,
        headers: options.headers,
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (chunk: Buffer) => chunks.push(chunk));
        res.on("end", () => {
          resolve({
            status: res.statusCode ?? 0,
            headers: res.headers,
            body: Buffer.concat(chunks).toString("utf8"),
          });
        });
      },
    );
    req.on("error", reject);
    if (options.body) req.write(options.body);
    req.end();
  });
}

describe("startHyperFramesGateway", () => {
  it("serves only verified static frontend paths, enforces Host/Origin/redirects, and streams /api/events", async () => {
    await using root = await NodeFSP.mkdtempDisposable(
      NodePath.join(NodeOS.tmpdir(), "hf-gateway-test-"),
    );
    const distDir = NodePath.join(root.path, "dist");
    const assetsDir = NodePath.join(distDir, "assets");
    const iconsDir = NodePath.join(distDir, "icons");
    await NodeFSP.mkdir(assetsDir, { recursive: true });
    await NodeFSP.mkdir(iconsDir, { recursive: true });
    await NodeFSP.writeFile(
      NodePath.join(distDir, "index.html"),
      "<!doctype html><html><head><title>HyperFrames Studio</title></head><body>ok</body></html>",
    );
    await NodeFSP.writeFile(NodePath.join(assetsDir, "app.js"), "console.log('edition');");
    await NodeFSP.writeFile(NodePath.join(root.path, "secret.txt"), "do-not-leak");
    await NodeFSP.symlink(
      NodePath.join(root.path, "secret.txt"),
      NodePath.join(iconsDir, "escape.txt"),
    );

    const seenUpstream: Array<{ path: string; headers: NodeHttp.IncomingHttpHeaders }> = [];
    let upstreamOrigin = "";
    const upstream = NodeHttp.createServer((req, res) => {
      seenUpstream.push({ path: req.url ?? "", headers: req.headers });
      if (req.url === "/api/projects") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ projects: [{ id: "project" }] }));
        return;
      }
      if (req.url === "/api/redirect-local") {
        res.writeHead(302, { Location: `${upstreamOrigin}/api/projects` });
        res.end();
        return;
      }
      if (req.url === "/api/redirect-external") {
        res.writeHead(302, { Location: "https://evil.example/steal" });
        res.end();
        return;
      }
      if (req.url === "/api/events") {
        res.writeHead(200, {
          "Content-Type": "text/event-stream",
          "Cache-Control": "no-cache",
          Connection: "keep-alive",
        });
        res.write('event: file-change\ndata: {"path":"index.html"}\n\n');
        return;
      }
      res.writeHead(404);
      res.end("upstream-404");
    });

    await new Promise<void>((resolve) => upstream.listen(0, "127.0.0.1", () => resolve()));
    const upstreamAddr = upstream.address();
    if (!upstreamAddr || typeof upstreamAddr === "string") throw new Error("bad upstream addr");
    upstreamOrigin = `http://127.0.0.1:${upstreamAddr.port}`;

    const gateway = await startHyperFramesGateway(distDir, upstreamOrigin);
    const gatewayPort = Number(new URL(gateway.origin).port);

    try {
      const shellRes = await rawRequest(gatewayPort, {
        path: "/",
        headers: { Host: `127.0.0.1:${gatewayPort}` },
      });
      expect(shellRes.status).toBe(200);
      expect(shellRes.body).toContain('<meta name="hyperframes-local-share" content="1">');
      expect(shellRes.body).toContain("<script>window.__HF_CLI_TELEMETRY_DISABLED=true;</script>");
      expect(shellRes.body.indexOf("__HF_CLI_TELEMETRY_DISABLED")).toBeLessThan(
        shellRes.body.indexOf("</head>"),
      );
      expect(shellRes.headers["x-frame-options"]).toBe("SAMEORIGIN");
      expect(shellRes.headers["content-security-policy"]).toBe("frame-ancestors 'self'");

      const assetRes = await rawRequest(gatewayPort, {
        path: "/assets/app.js",
        headers: { Host: `127.0.0.1:${gatewayPort}` },
      });
      expect(assetRes.status).toBe(200);
      expect(assetRes.body).toContain("edition");
      expect(assetRes.headers["cache-control"]).toContain("immutable");

      for (const badPath of [
        "/arbitrary",
        "/secret.txt",
        "/assets/%2e%2e/index.html",
        "/icons/escape.txt",
      ]) {
        const res = await rawRequest(gatewayPort, {
          path: badPath,
          headers: { Host: `127.0.0.1:${gatewayPort}` },
        });
        expect(res.status).toBe(404);
      }

      const forgedHost = await rawRequest(gatewayPort, {
        path: "/",
        headers: { Host: "evil.example" },
      });
      expect(forgedHost.status).toBe(403);

      const badOrigin = await rawRequest(gatewayPort, {
        path: "/api/projects",
        headers: { Host: `127.0.0.1:${gatewayPort}`, Origin: "https://evil.example" },
      });
      expect(badOrigin.status).toBe(403);

      const badPostSite = await rawRequest(gatewayPort, {
        method: "POST",
        path: "/api/projects",
        headers: {
          Host: `127.0.0.1:${gatewayPort}`,
          Origin: gateway.origin,
          "Sec-Fetch-Site": "cross-site",
        },
      });
      expect(badPostSite.status).toBe(403);

      const opaqueGet = await rawRequest(gatewayPort, {
        path: "/api/projects",
        headers: {
          Host: `127.0.0.1:${gatewayPort}`,
          Origin: "null",
          "Sec-Fetch-Site": "cross-site",
          "X-Forwarded-Host": "attacker.example",
        },
      });
      expect(opaqueGet.status).toBe(200);
      const lastForwarded = seenUpstream.at(-1)!;
      expect(lastForwarded.headers.host).toBe(`127.0.0.1:${upstreamAddr.port}`);
      expect(lastForwarded.headers.origin).toBe("null");
      expect(lastForwarded.headers["x-forwarded-host"]).toBeUndefined();

      const localRedir = await rawRequest(gatewayPort, {
        path: "/api/redirect-local",
        headers: { Host: `127.0.0.1:${gatewayPort}` },
      });
      expect(localRedir.status).toBe(302);
      expect(localRedir.headers.location).toBe(`${gateway.origin}/api/projects`);

      const extRedir = await rawRequest(gatewayPort, {
        path: "/api/redirect-external",
        headers: { Host: `127.0.0.1:${gatewayPort}` },
      });
      expect(extRedir.status).toBe(502);

      const abort = new AbortController();
      // oxlint-disable-next-line effecttsgo/global-fetch -- Loopback test client.
      const sseRes = await fetch(`${gateway.origin}/api/events`, { signal: abort.signal });
      expect(sseRes.status).toBe(200);
      const reader = sseRes.body!.getReader();
      const firstChunk = await reader.read();
      expect(new TextDecoder().decode(firstChunk.value)).toContain("file-change");
      abort.abort();
      await reader.cancel().catch(() => {});
    } finally {
      await gateway.close();
      upstream.closeAllConnections();
      await new Promise<void>((resolve) => upstream.close(() => resolve()));
    }
  });

  it("rejects non-loopback upstreams and symlinked edition index.html", async () => {
    await using root = await NodeFSP.mkdtempDisposable(
      NodePath.join(NodeOS.tmpdir(), "hf-gateway-bad-"),
    );
    const distDir = NodePath.join(root.path, "dist");
    await NodeFSP.mkdir(distDir, { recursive: true });
    await NodeFSP.writeFile(NodePath.join(root.path, "real.html"), "<html></html>");
    await NodeFSP.symlink(
      NodePath.join(root.path, "real.html"),
      NodePath.join(distDir, "index.html"),
    );

    await expect(startHyperFramesGateway(distDir, "https://example.com")).rejects.toThrow(
      "Invalid HyperFrames upstream origin",
    );
    await expect(startHyperFramesGateway(distDir, "http://127.0.0.1:49999")).rejects.toThrow(
      "Invalid HyperFrames edition index.html",
    );
  });
});
