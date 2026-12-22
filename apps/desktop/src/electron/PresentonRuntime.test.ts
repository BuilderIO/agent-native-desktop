// oxlint-disable effecttsgo/node-builtin-import -- Targeted unit and loopback integration tests for PresentonRuntime.
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { expect, it } from "vite-plus/test";
import {
  createPresentonRuntime,
  isAllowedPresentonPath,
  isBlockedPresentonPath,
  presentonEnv,
  presentonRouteTarget,
} from "./PresentonRuntime.ts";

it("allows the editor's own pages, static and API surface", () => {
  for (const path of [
    "/",
    "/_next/static/chunks/app.js",
    "/dashboard",
    "/presentation?id=1",
    "/templates",
    "/vendor/tailwindcss-browser-4.3.3.js",
    "/Logo.png",
    "/api/user-config",
    "/api/runtime-config",
    "/api/telemetry-status",
    "/api/v1/ppt/presentation/all",
    "/api/v1/auth/verify",
    "/api/v2/ppt/presentation",
    "/openapi.json",
    "/static/x.css",
    "/app_data/images/a.png",
  ]) {
    expect(isAllowedPresentonPath(new URL("http://x" + path).pathname)).toBe(true);
  }
});

it("denies disabled network surfaces, host file reads, and raw uploaded content, even under an allowed prefix", () => {
  for (const path of [
    "/mcp",
    "/mcp/tools",
    "/api/v1/webhook/x",
    "/api/v1/ppt/community/presentations",
    "/community",
    "/app_data/uploads/evil.html",
    "/app_data/pptx-to-html/x.html",
    "/app_data/pptx-to-json/x.json",
    "/api/v1/ppt/../../../etc/passwd",
    "/dashboard/%2e%2e/secret",
    "/dashboard//evil",
  ]) {
    expect(isBlockedPresentonPath(path)).toBe(true);
    expect(isAllowedPresentonPath(path)).toBe(false);
  }
});

it("denies anything not on the allowlist", () => {
  for (const path of [
    "/wp-login.php",
    "/api/v1/unknown",
    "/api/read-file",
    "/api/github-stars",
    "/etc/passwd",
    "/..",
    "/secret",
  ]) {
    expect(isAllowedPresentonPath(path)).toBe(false);
  }
});

it("routes API, docs, static and app_data to FastAPI and the rest to Next", () => {
  expect(presentonRouteTarget("/api/v1/ppt/presentation/all")).toBe("fastapi");
  expect(presentonRouteTarget("/api/v2/ppt/presentation")).toBe("fastapi");
  expect(presentonRouteTarget("/docs")).toBe("fastapi");
  expect(presentonRouteTarget("/openapi.json")).toBe("fastapi");
  expect(presentonRouteTarget("/static/x.css")).toBe("fastapi");
  expect(presentonRouteTarget("/app_data/images/a.png")).toBe("fastapi");
  expect(presentonRouteTarget("/api/user-config")).toBe("next");
  expect(presentonRouteTarget("/vendor/tailwindcss-browser-4.3.3.js")).toBe("next");
  expect(presentonRouteTarget("/")).toBe("next");
  expect(presentonRouteTarget("/dashboard")).toBe("next");
  expect(presentonRouteTarget("/_next/static/chunks/app.js")).toBe("next");
});

it("builds an isolated, offline, same-origin environment with a server-only token", () => {
  const env = presentonEnv({
    workspace: "/ws",
    dataRoot: "/data",
    token: "0123456789abcdef0123456789abcdef0123456789abcdef",
    fastapiPort: 40000,
    nextPort: 40001,
  });
  // Everything writable lives under dataRoot, never the real home.
  for (const key of [
    "HOME",
    "TMPDIR",
    "APP_DATA_DIRECTORY",
    "USER_CONFIG_PATH",
    "HF_HOME",
    "FASTEMBED_CACHE_PATH",
  ]) {
    expect(env[key]?.startsWith("/data/")).toBe(true);
  }
  // Offline and telemetry-free by construction.
  expect(env.HF_HUB_OFFLINE).toBe("1");
  expect(env.TRANSFORMERS_OFFLINE).toBe("1");
  expect(env.DISABLE_ANONYMOUS_TRACKING).toBe("true");
  // Desktop mode with a long token and a loopback host/origin allowlist.
  expect(env.PRESENTON_ELECTRON).toBe("true");
  expect(env.PRESENTON_DESKTOP_TOKEN?.length).toBeGreaterThanOrEqual(32);
  expect(env.PRESENTON_DESKTOP_ORIGINS).toBe("http://127.0.0.1:40000,http://127.0.0.1:40001");
  // The Next server reaches FastAPI over loopback; the client stays same-origin.
  expect(env.FAST_API_INTERNAL_URL).toBe("http://127.0.0.1:40000");
  // The token must never be inlined into the client bundle.
  expect(
    Object.keys(env).some(
      (key) => key.startsWith("NEXT_PUBLIC_") && env[key] === env.PRESENTON_DESKTOP_TOKEN,
    ),
  ).toBe(false);
});

it("supervises loopback Next and FastAPI processes on t3code-dev, forwards RSC headers, injects token, and stops cleanly", async () => {
  await using tmp = await NodeFSP.mkdtempDisposable(
    NodePath.join(NodeOS.tmpdir(), "presenton-rt-"),
  );
  const workspace = NodePath.join(tmp.path, "workspace");
  const fastapiDir = NodePath.join(workspace, "servers", "fastapi");
  const venvBin = NodePath.join(fastapiDir, ".venv", "bin");
  const dist = NodePath.join(tmp.path, "dist");
  await NodeFSP.mkdir(venvBin, { recursive: true });
  await NodeFSP.mkdir(dist, { recursive: true });

  // Fake python wrapper that runs our Node stub so the test does not depend on system Python.
  const pythonStub = NodePath.join(venvBin, "python");
  await NodeFSP.writeFile(pythonStub, `#!/bin/sh\nexec "${process.execPath}" "$@"\n`, {
    mode: 0o755,
  });
  await NodeFSP.writeFile(
    NodePath.join(fastapiDir, "server.py"),
    `
const http = require("node:http");
const portIdx = process.argv.indexOf("--port");
const port = Number(process.argv[portIdx + 1]);
const expected = process.env.PRESENTON_DESKTOP_TOKEN;
http.createServer((req, res) => {
  if (req.headers["x-presenton-desktop-token"] !== expected) {
    res.writeHead(401);
    res.end("unauthorized");
    return;
  }
  if (req.url === "/openapi.json") {
    res.writeHead(200, { "content-type": "application/json" });
    res.end('{"openapi":"3.1.0"}');
    return;
  }
  if (req.url === "/app_data/images/doc.html") {
    res.writeHead(200, { "content-type": "text/html" });
    res.end("<script>evil()</script>");
    return;
  }
  res.writeHead(200, { "content-type": "application/json" });
  res.end(JSON.stringify({ service: "fastapi", path: req.url }));
}).listen(port, "127.0.0.1");
`,
  );
  await NodeFSP.writeFile(
    NodePath.join(dist, "server.js"),
    `
const http = require("node:http");
const port = Number(process.env.PORT);
const expected = process.env.PRESENTON_DESKTOP_TOKEN;
http.createServer((req, res) => {
  if (req.headers["x-presenton-desktop-token"] !== expected) {
    res.writeHead(401);
    res.end("unauthorized");
    return;
  }
  if (req.url === "/dashboard") {
    res.writeHead(200, { "content-type": "text/x-component" });
    res.end(JSON.stringify({ service: "next", rsc: req.headers["rsc"] ?? null }));
    return;
  }
  res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
  res.end("<html><body>Presenton</body></html>");
}).listen(port, "127.0.0.1");
`,
  );

  const runtime = createPresentonRuntime(NodePath.join(tmp.path, "data"));
  const origin = "t3code-dev://presenton.artcraft.invalid";
  const context = { workspace, node: process.execPath, origin, dist };
  try {
    const home = await runtime.handle(new Request(origin + "/"), context);
    expect(home.status).toBe(200);
    expect(await home.text()).toContain("Presenton");

    const rsc = await runtime.handle(
      new Request(origin + "/dashboard", { headers: { rsc: "1" } }),
      context,
    );
    expect(rsc.status).toBe(200);
    expect(await rsc.json()).toEqual({ service: "next", rsc: "1" });

    const api = await runtime.handle(new Request(origin + "/api/v1/ppt/presentation/all"), context);
    expect(api.status).toBe(200);
    expect(await api.json()).toEqual({ service: "fastapi", path: "/api/v1/ppt/presentation/all" });

    const inert = await runtime.handle(new Request(origin + "/app_data/images/doc.html"), context);
    expect(inert.status).toBe(200);
    expect(inert.headers.get("content-security-policy")).toBe("default-src 'none'; sandbox");
    expect(inert.headers.get("content-disposition")).toBe("attachment");

    const denied = await runtime.handle(new Request(origin + "/api/read-file"), context);
    expect(denied.status).toBe(404);
  } finally {
    await runtime.stop();
  }
});
