// @effect-diagnostics nodeBuiltinImport:off globalTimers:off -- Targeted unit and local loopback integration tests for OpenDesignRuntime.
import * as NodeFSP from "node:fs/promises";
import * as NodeHttp from "node:http";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import {
  OPENDESIGN_FRAME_HEADER,
  OPENDESIGN_GUEST_HOST,
  type OpenDesignRuntime,
  type OpenDesignRuntimeContext,
  createOpenDesignRequestGate,
  createOpenDesignRuntime,
  evaluateOpenDesignRoute,
  openDesignEnv,
} from "./OpenDesignRuntime.ts";
import { spawnLocalWebProcess } from "./LocalWebProcess.ts";

const EDITOR_ORIGIN = `t3code://${OPENDESIGN_GUEST_HOST}`;
const DESKTOP_ORIGIN = "t3code://app";

const tempDirs: string[] = [];
const activeRuntimes: OpenDesignRuntime[] = [];

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function pidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException | undefined)?.code !== "ESRCH";
  }
}

async function createFixtureWorkspace(root: string): Promise<string> {
  const workspace = NodePath.join(root, "workspace");
  const distDir = NodePath.join(workspace, "apps", "daemon", "dist");
  await NodeFSP.mkdir(distDir, { recursive: true });

  // Mimics upstream apps/daemon/dist/server.js startServer({ port: 0, host: "127.0.0.1", returnServer: true }).
  const fixtureServer = `
import { spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";

export async function startServer({ port = 0, host = "127.0.0.1", returnServer = false } = {}) {
  const dataDir = process.env.OD_DATA_DIR || "";
  const stateFile = path.join(dataDir, "projects.json");
  if (dataDir) {
    fs.mkdirSync(dataDir, { recursive: true });
    if (!fs.existsSync(stateFile)) fs.writeFileSync(stateFile, "[]", "utf8");
  }

  // Spawn a child helper inside the same process group to prove stop() leaves zero orphans.
  const helper = spawn(process.execPath, ["-e", "setInterval(() => {}, 60000)"], {
    stdio: "ignore",
  });
  const helperPid = helper.pid;

  let shutdownCalled = false;
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url || "/", "http://127.0.0.1");
    if (url.pathname === "/api/ready") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ ok: true, ready: true }));
      return;
    }
    if (url.pathname === "/api/health") {
      const addr = server.address();
      res.writeHead(200, {
        "Content-Type": "application/json",
        "Set-Cookie": "od_leak=1; Path=/",
        "Access-Control-Allow-Origin": "*",
      });
      res.end(
        JSON.stringify({
          ok: true,
          pid: process.pid,
          helperPid,
          port: typeof addr === "object" && addr ? addr.port : 0,
          home: process.env.HOME,
          dataDir: process.env.OD_DATA_DIR,
          sandboxMode: process.env.OD_SANDBOX_MODE,
          hasBootstrapFileEnv: Object.hasOwn(process.env, "OD_BOOTSTRAP_AUTH_FILE"),
          hasPersonalSecret: Object.hasOwn(process.env, "OD_TEST_PERSONAL_SECRET"),
          sawAuthHeader: Object.hasOwn(req.headers, "x-agent-native-od-auth"),
          sawFrameHeader: Object.hasOwn(req.headers, "x-agent-native-opendesign-frame"),
          sawCookieHeader: Object.hasOwn(req.headers, "cookie"),
        }),
      );
      return;
    }
    if (url.pathname === "/api/projects" && req.method === "GET") {
      const projects = JSON.parse(fs.readFileSync(stateFile, "utf8"));
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ projects }));
      return;
    }
    if (url.pathname === "/api/projects" && req.method === "POST") {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const body = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
      const projects = JSON.parse(fs.readFileSync(stateFile, "utf8"));
      const item = { id: "p-" + (projects.length + 1), name: body.name || "Untitled" };
      projects.push(item);
      fs.writeFileSync(stateFile, JSON.stringify(projects), "utf8");
      res.writeHead(201, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ project: item }));
      return;
    }
    if (url.pathname === "/api/app-config" && req.method === "PUT") {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(Buffer.concat(chunks));
      return;
    }
    if (url.pathname === "/api/projects/p1/events") {
      res.writeHead(200, {
        "Content-Type": "text/event-stream; charset=utf-8",
        "Cache-Control": "public, max-age=3600",
      });
      res.write("id: 1\\ndata: " + JSON.stringify({ lastEventId: req.headers["last-event-id"] || null }) + "\\n\\n");
      const timer = setInterval(() => {
        res.write("id: 2\\ndata: tick\\n\\n");
      }, 25);
      req.on("close", () => clearInterval(timer));
      return;
    }
    if (url.pathname === "/artifacts/demo.html" || url.pathname === "/api/projects/p1/raw/index.html") {
      res.writeHead(200, {
        "Content-Type": "text/html; charset=utf-8",
        "Set-Cookie": "preview_cookie=bad",
        "Access-Control-Allow-Origin": "*",
      });
      res.end("<!doctype html><html><body><script>window.x=1</script></body></html>");
      return;
    }
    if (url.pathname === "/frames/icon.svg") {
      res.writeHead(200, { "Content-Type": "image/svg+xml" });
      res.end("<svg xmlns=\\"http://www.w3.org/2000/svg\\"></svg>");
      return;
    }
    if (url.pathname === "/frames/thumb.png") {
      res.writeHead(200, { "Content-Type": "image/png" });
      res.end(Buffer.from([137, 80, 78, 71]));
      return;
    }
    if (url.pathname === "/artifacts/styles.css") {
      res.writeHead(200, { "Content-Type": "text/css; charset=utf-8" });
      res.end("body { color: black; }");
      return;
    }
    if (url.pathname === "/artifacts/redirect-external") {
      res.writeHead(302, { Location: "https://evil.example/phish" });
      res.end();
      return;
    }
    if (url.pathname === "/artifacts/redirect-proto-rel") {
      res.writeHead(302, { Location: "//evil.example/phish" });
      res.end();
      return;
    }
    if (url.pathname === "/artifacts/redirect-blocked-api") {
      res.writeHead(302, { Location: "/api/daemon/status" });
      res.end();
      return;
    }
    if (url.pathname === "/artifacts/redirect-safe") {
      const addr = server.address();
      const boundPort = typeof addr === "object" && addr ? addr.port : 0;
      res.writeHead(301, { Location: "http://127.0.0.1:" + boundPort + "/artifacts/demo.html?v=1" });
      res.end();
      return;
    }
    res.writeHead(404, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ error: "not_found" }));
  });

  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, host, () => resolve());
  });
  const addr = server.address();
  const url = "http://" + host + ":" + addr.port;
  const shutdown = async () => {
    if (shutdownCalled) return;
    shutdownCalled = true;
    try { helper.kill("SIGTERM"); } catch {}
  };
  return returnServer ? { url, server, shutdown } : url;
}
`;
  await NodeFSP.writeFile(NodePath.join(distDir, "server.js"), fixtureServer, "utf8");
  return workspace;
}

function rawLoopbackGet(
  port: number,
  path: string,
  headers: Record<string, string> = {},
): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const req = NodeHttp.request(
      { hostname: "127.0.0.1", port, path, method: "GET", headers },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (chunk: Buffer) => chunks.push(chunk));
        res.once("end", () =>
          resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString("utf8") }),
        );
      },
    );
    req.once("error", reject);
    req.end();
  });
}

afterEach(async () => {
  await Promise.all(activeRuntimes.splice(0).map((runtime) => runtime.stop().catch(() => {})));
  await Promise.all(
    tempDirs.splice(0).map((dir) => NodeFSP.rm(dir, { recursive: true, force: true })),
  );
  delete process.env.OD_TEST_PERSONAL_SECRET;
});

describe("createOpenDesignRequestGate", () => {
  it("stamps only trusted OpenDesign backend requests and strips spoofed headers", () => {
    const gate = createOpenDesignRequestGate();

    // Trusted editor frame targeting /api/* gets editor scope.
    const stamped = gate.stamp({
      url: `${EDITOR_ORIGIN}/api/projects`,
      method: "POST",
      requestHeaders: { [OPENDESIGN_FRAME_HEADER]: "forged", Accept: "application/json" },
      frame: { url: `${EDITOR_ORIGIN}/` },
    });
    expect(stamped[OPENDESIGN_FRAME_HEADER]).toBeDefined();
    expect(stamped[OPENDESIGN_FRAME_HEADER]).not.toBe("forged");
    expect(gate.authorize(new Request(`${EDITOR_ORIGIN}/api/projects`, { headers: stamped }))).toBe(
      "editor",
    );

    // Unrelated paths on opendesign host (e.g. static root) are never stamped.
    const rootReq = gate.stamp({
      url: `${EDITOR_ORIGIN}/index.html`,
      requestHeaders: { [OPENDESIGN_FRAME_HEADER]: "forged" },
      frame: { url: `${EDITOR_ORIGIN}/` },
    });
    expect(rootReq[OPENDESIGN_FRAME_HEADER]).toBeUndefined();

    // Unrelated hosts are never stamped and spoofed headers are stripped.
    const otherHost = gate.stamp({
      url: "t3code://excalidraw.artcraft.invalid/api/projects",
      requestHeaders: { "X-Agent-Native-OpenDesign-Frame": "forged" },
      frame: { url: "t3code://excalidraw.artcraft.invalid/" },
    });
    expect(otherHost[OPENDESIGN_FRAME_HEADER]).toBeUndefined();
    expect(otherHost["X-Agent-Native-OpenDesign-Frame"]).toBeUndefined();

    // Other apps or desktop shell frames targeting OpenDesign are never stamped.
    const crossFrame = gate.stamp({
      url: `${EDITOR_ORIGIN}/api/projects`,
      requestHeaders: { [OPENDESIGN_FRAME_HEADER]: "forged" },
      frame: { url: `${DESKTOP_ORIGIN}/chat` },
    });
    expect(crossFrame[OPENDESIGN_FRAME_HEADER]).toBeUndefined();

    // Preview/artifact frames never receive editor scope and cannot access /api/projects.
    const previewApi = gate.stamp({
      url: `${EDITOR_ORIGIN}/api/projects`,
      method: "POST",
      requestHeaders: {},
      frame: { url: `${EDITOR_ORIGIN}/artifacts/demo.html` },
    });
    expect(previewApi[OPENDESIGN_FRAME_HEADER]).toBeUndefined();

    // Preview/artifact frames may read sibling preview assets under read-only preview scope.
    const previewAsset = gate.stamp({
      url: `${EDITOR_ORIGIN}/artifacts/styles.css`,
      method: "GET",
      requestHeaders: {},
      frame: { url: `${EDITOR_ORIGIN}/artifacts/demo.html` },
    });
    expect(
      gate.authorize(
        new Request(`${EDITOR_ORIGIN}/artifacts/styles.css`, { headers: previewAsset }),
      ),
    ).toBe("preview");

    // Uncommitted sub-iframe created by trusted editor gets preview scope for preview reads only.
    const subframeNav = gate.stamp({
      url: `${EDITOR_ORIGIN}/api/projects/p1/raw/index.html`,
      method: "GET",
      requestHeaders: {},
      frame: { url: "about:blank", parent: { url: `${EDITOR_ORIGIN}/` } },
    });
    expect(
      gate.authorize(
        new Request(`${EDITOR_ORIGIN}/api/projects/p1/raw/index.html`, { headers: subframeNav }),
      ),
    ).toBe("preview");
  });
});

describe("openDesignEnv", () => {
  it("isolates HOME, XDG, TMPDIR, and OD_DATA_DIR with zero inherited personal env", () => {
    const env = openDesignEnv({
      home: "/data/profile/home",
      dataDir: "/data/data",
      xdgData: "/data/profile/xdg/data",
      xdgConfig: "/data/profile/xdg/config",
      xdgState: "/data/profile/xdg/state",
      xdgCache: "/data/profile/xdg/cache",
      tmpDir: "/data/profile/tmp",
      authFile: "/data/profile/tmp/launch-1/auth.json",
    });
    expect(env.HOME).toBe("/data/profile/home");
    expect(env.OD_DATA_DIR).toBe("/data/data");
    expect(env.OD_BIND_HOST).toBe("127.0.0.1");
    expect(env.OD_PORT).toBe("0");
    expect(env.OD_SANDBOX_MODE).toBe("1");
    expect(env.OD_REQUIRE_DESKTOP_AUTH).toBe("1");
    expect(env.OD_METRICS_ENDPOINT).toBe("disabled");
    expect(env.PATH).toBe("/usr/bin:/bin:/usr/sbin:/sbin");
    expect(env.ANTHROPIC_API_KEY).toBeUndefined();
    expect(env.OPENAI_API_KEY).toBeUndefined();
    expect(env.GITHUB_TOKEN).toBeUndefined();
  });
});

describe("evaluateOpenDesignRoute positive allowlist", () => {
  it("allows local workspace routes and denies host commands, host files, egress, and unknown endpoints", () => {
    for (const [method, path] of [
      ["GET", "/api/health"],
      ["GET", "/api/ready"],
      ["GET", "/api/version"],
      ["GET", "/api/preview/isolation"],
      ["GET", "/api/app-config"],
      ["PUT", "/api/app-config"],
      ["GET", "/api/projects"],
      ["POST", "/api/projects"],
      ["PATCH", "/api/projects/p1"],
      ["DELETE", "/api/projects/p1"],
      ["GET", "/api/projects/p1/events"],
      ["POST", "/api/projects/p1/files"],
      ["GET", "/api/projects/p1/raw/index.html"],
      ["GET", "/api/projects/p1/preview/scope1/index.html"],
      ["GET", "/api/projects/p1/conversations/c1/comments"],
      ["POST", "/api/projects/p1/conversations/c1/comments"],
      ["PATCH", "/api/projects/p1/conversations/c1/comments/cm1"],
      ["GET", "/artifacts/demo.html"],
      ["GET", "/frames/thumb.png"],
    ] as const) {
      expect(evaluateOpenDesignRoute(method, path).allowed, `${method} ${path}`).toBe(true);
    }

    for (const [method, path, expectedStatus] of [
      // Host shells, editors, dialogs, filesystem probes, folder imports
      ["POST", "/api/projects/p1/terminals", 403],
      ["GET", "/api/projects/p1/terminals", 403],
      ["POST", "/api/projects/p1/terminals/t1/stdin", 403],
      ["GET", "/api/editors", 403],
      ["POST", "/api/projects/p1/open-in", 403],
      ["POST", "/api/system/open-external", 403],
      ["POST", "/api/dialog/open-folder", 403],
      ["POST", "/api/dir-exists", 403],
      ["GET", "/api/recent-dirs", 403],
      ["GET", "/api/project-locations", 403],
      ["PUT", "/api/project-locations", 403],
      ["POST", "/api/import/folder", 403],
      ["POST", "/api/projects/p1/working-dir", 403],
      ["POST", "/api/design-systems/import/local", 403],
      ["POST", "/api/plugins/upload-folder", 403],
      // Agent/CLI/routine/browser execution and daemon control
      ["POST", "/api/chat", 403],
      ["POST", "/api/runs", 403],
      ["POST", "/api/runs/r1/steer", 403],
      ["POST", "/api/projects/p1/browser-sessions", 403],
      ["POST", "/api/orbit/run", 403],
      ["POST", "/api/routines", 403],
      ["POST", "/api/daemon/shutdown", 403],
      ["GET", "/api/daemon/status", 403],
      ["GET", "/api/daemon/db", 403],
      ["GET", "/api/metrics", 403],
      ["GET", "/api/diagnostics/export", 403],
      ["POST", "/api/agents/antigravity/oauth-launch", 403],
      ["POST", "/api/agents/deepseek-harness/companion/install", 403],
      ["PUT", "/api/mcp/servers", 403],
      ["POST", "/api/mcp/install/codex", 403],
      ["POST", "/api/tools/connectors/execute", 403],
      // Arbitrary egress, SSRF, remote installs, cloud OAuth/deploys
      ["POST", "/api/proxy/openai/stream", 403],
      ["POST", "/api/test/connection", 403],
      ["POST", "/api/provider/models", 403],
      ["GET", "/api/asset-cache", 403],
      ["POST", "/api/brands", 403],
      ["POST", "/api/research/search", 403],
      ["GET", "/api/whats-new", 403],
      ["GET", "/api/github/open-design", 403],
      ["POST", "/api/projects/p1/deploy", 403],
      ["POST", "/api/integrations/vela/login", 403],
      ["POST", "/api/xai/search", 403],
      ["POST", "/api/plugins/install", 403],
      ["POST", "/api/skills/install", 403],
      ["GET", "/api/projects/p1/powered/index.html", 403],
      // Default-deny for unknown endpoints
      ["GET", "/api/unlisted-future-endpoint", 403],
      // Path confusion / traversal / invalid methods
      ["GET", "/api/projects/p1/%74erminals", 403],
      ["GET", "/API/DAEMON/SHUTDOWN", 403],
      ["GET", "/api/projects/../daemon/status", 400],
      ["GET", "/api//health", 400],
      ["GET", "/api/projects/p1%2Fterminals", 400],
      ["POST", "/artifacts/demo.html", 405],
      ["DELETE", "/frames/thumb.png", 405],
      ["TRACE", "/api/health", 405],
      ["GET", "/index.html", 404],
    ] as const) {
      const decision = evaluateOpenDesignRoute(method, path);
      expect(decision.allowed, `${method} ${path}`).toBe(false);
      if (!decision.allowed) {
        expect(decision.status, `${method} ${path}`).toBe(expectedStatus);
      }
    }
  });
});

describe("createOpenDesignRuntime", () => {
  it("launches once on demand, enforces loopback auth + isolation + preview sandboxing + SSE + orphan-free stop", async () => {
    process.env.OD_TEST_PERSONAL_SECRET = "must-not-inherit";
    const root = await makeTempDir("od-rt-test-");
    const workspace = await createFixtureWorkspace(root);
    const dataRoot = NodePath.join(root, "persistent-data");
    const gate = createOpenDesignRequestGate();
    const spawnSpy = vi.fn(spawnLocalWebProcess);
    const runtime = createOpenDesignRuntime(dataRoot, { gate, spawnProcess: spawnSpy });
    activeRuntimes.push(runtime);

    const context: OpenDesignRuntimeContext = {
      workspace,
      node: process.execPath,
      origin: EDITOR_ORIGIN,
    };

    const editorHeaders = (path: string, method = "GET", extra: Record<string, string> = {}) =>
      gate.stamp({
        url: `${EDITOR_ORIGIN}${path}`,
        method,
        requestHeaders: extra,
        frame: { url: `${EDITOR_ORIGIN}/` },
      });

    // 1. Untrusted / blocked requests fail closed BEFORE launching the daemon.
    const unauth = await runtime.handle(new Request(`${EDITOR_ORIGIN}/api/health`), context);
    expect(unauth.status).toBe(403);
    const crossOrigin = await runtime.handle(
      new Request(`${EDITOR_ORIGIN}/api/health`, {
        headers: editorHeaders("/api/health", "GET", { Origin: "https://evil.example" }),
      }),
      context,
    );
    expect(crossOrigin.status).toBe(403);
    const crossSite = await runtime.handle(
      new Request(`${EDITOR_ORIGIN}/api/health`, {
        headers: editorHeaders("/api/health", "GET", { "Sec-Fetch-Site": "cross-site" }),
      }),
      context,
    );
    expect(crossSite.status).toBe(403);
    const blockedRoute = await runtime.handle(
      new Request(`${EDITOR_ORIGIN}/api/projects/p1/terminals`, {
        method: "POST",
        headers: editorHeaders("/api/projects/p1/terminals", "POST"),
      }),
      context,
    );
    expect(blockedRoute.status).toBe(403);
    const isolation = await runtime.handle(
      new Request(`${EDITOR_ORIGIN}/api/preview/isolation`, {
        headers: editorHeaders("/api/preview/isolation"),
      }),
      context,
    );
    expect(isolation.status).toBe(200);
    expect(await isolation.json()).toEqual({
      supported: false,
      projectOrigins: false,
      baseOrigin: null,
      pathPrefix: "powered",
    });
    expect(spawnSpy).not.toHaveBeenCalled();

    // 2. Concurrent trusted requests launch the daemon exactly once.
    const [h1, h2] = await Promise.all([
      runtime.handle(
        new Request(`${EDITOR_ORIGIN}/api/health`, {
          headers: editorHeaders("/api/health", "GET", { Cookie: "host=secret" }),
        }),
        context,
      ),
      runtime.handle(
        new Request(`${EDITOR_ORIGIN}/api/health`, { headers: editorHeaders("/api/health") }),
        context,
      ),
    ]);
    expect(spawnSpy).toHaveBeenCalledTimes(1);
    expect(h1.status).toBe(200);
    expect(h2.status).toBe(200);
    expect(h1.headers.get("set-cookie")).toBeNull();
    expect(h1.headers.get("access-control-allow-origin")).toBeNull();
    expect(h1.headers.get("content-security-policy")).toBe(
      "default-src 'none'; frame-ancestors 'none'",
    );
    expect(h1.headers.get("cross-origin-resource-policy")).toBe("same-origin");
    expect(h1.headers.get("x-content-type-options")).toBe("nosniff");

    const health = (await h1.json()) as {
      ok: boolean;
      pid: number;
      helperPid: number;
      port: number;
      home: string;
      dataDir: string;
      sandboxMode: string;
      hasBootstrapFileEnv: boolean;
      hasPersonalSecret: boolean;
      sawAuthHeader: boolean;
      sawFrameHeader: boolean;
      sawCookieHeader: boolean;
    };
    expect(health.ok).toBe(true);
    expect(health.port).toBeGreaterThan(0);
    expect(health.home).toContain("persistent-data");
    expect(health.dataDir).toContain("persistent-data");
    expect(health.dataDir.startsWith(workspace)).toBe(false);
    expect(health.sandboxMode).toBe("1");
    expect(health.hasBootstrapFileEnv).toBe(false);
    expect(health.hasPersonalSecret).toBe(false);
    expect(health.sawAuthHeader).toBe(false);
    expect(health.sawFrameHeader).toBe(false);
    expect(health.sawCookieHeader).toBe(false);

    // 3. Direct loopback access without per-launch token is rejected with 401; no launch secret remains on disk.
    const rawUnauth = await rawLoopbackGet(health.port, "/api/health");
    expect(rawUnauth.status).toBe(401);
    const rawWrong = await rawLoopbackGet(health.port, "/api/ready", {
      "x-agent-native-od-auth": "wrong-token",
    });
    expect(rawWrong.status).toBe(401);
    const tmpEntries = await NodeFSP.readdir(NodePath.join(dataRoot, "profile", "tmp"));
    expect(tmpEntries.filter((name) => name.startsWith("launch-"))).toEqual([]);

    // 4. Body guards reject arbitrary host paths and privileged app-config keys while allowing safe mutations.
    const badProject = await runtime.handle(
      new Request(`${EDITOR_ORIGIN}/api/projects`, {
        method: "POST",
        headers: editorHeaders("/api/projects", "POST", { "Content-Type": "application/json" }),
        body: JSON.stringify({ name: "Escape", baseDir: "/Users/steve" }),
      }),
      context,
    );
    expect(badProject.status).toBe(403);

    const goodProject = await runtime.handle(
      new Request(`${EDITOR_ORIGIN}/api/projects`, {
        method: "POST",
        headers: editorHeaders("/api/projects", "POST", { "Content-Type": "application/json" }),
        body: JSON.stringify({ name: "Safe Design" }),
      }),
      context,
    );
    expect(goodProject.status).toBe(201);

    const badConfig = await runtime.handle(
      new Request(`${EDITOR_ORIGIN}/api/app-config`, {
        method: "PUT",
        headers: editorHeaders("/api/app-config", "PUT", { "Content-Type": "application/json" }),
        body: JSON.stringify({ agentCliEnv: { claude: { PATH: "/tmp" } } }),
      }),
      context,
    );
    expect(badConfig.status).toBe(403);

    const goodConfig = await runtime.handle(
      new Request(`${EDITOR_ORIGIN}/api/app-config`, {
        method: "PUT",
        headers: editorHeaders("/api/app-config", "PUT", { "Content-Type": "application/json" }),
        body: JSON.stringify({ onboardingCompleted: true }),
      }),
      context,
    );
    expect(goodConfig.status).toBe(200);

    // 5. Active preview docs are sandboxed without allow-same-origin and permit frame-ancestors 'self' + Desktop shell.
    const htmlPreview = await runtime.handle(
      new Request(`${EDITOR_ORIGIN}/api/projects/p1/raw/index.html`, {
        headers: editorHeaders("/api/projects/p1/raw/index.html"),
      }),
      context,
    );
    expect(htmlPreview.status).toBe(200);
    const htmlCsp = htmlPreview.headers.get("content-security-policy") ?? "";
    expect(htmlCsp).toContain("sandbox allow-scripts");
    expect(htmlCsp).not.toContain("allow-same-origin");
    expect(htmlCsp).toContain("connect-src 'none'");
    expect(htmlCsp).toContain(`frame-ancestors 'self' ${DESKTOP_ORIGIN}`);
    expect(htmlPreview.headers.get("set-cookie")).toBeNull();
    expect(htmlPreview.headers.get("access-control-allow-origin")).toBeNull();

    const svgFrame = await runtime.handle(
      new Request(`${EDITOR_ORIGIN}/frames/icon.svg`, {
        headers: editorHeaders("/frames/icon.svg"),
      }),
      context,
    );
    expect(svgFrame.status).toBe(200);
    const svgCsp = svgFrame.headers.get("content-security-policy") ?? "";
    expect(svgCsp).toContain("sandbox;");
    expect(svgCsp).not.toContain("allow-scripts");
    expect(svgCsp).not.toContain("allow-same-origin");
    expect(svgCsp).toContain(`frame-ancestors 'self' ${DESKTOP_ORIGIN}`);

    // Preview frame with opaque Origin: null can read sibling CSS asset but cannot reach /api/projects.
    const previewCssHeaders = gate.stamp({
      url: `${EDITOR_ORIGIN}/artifacts/styles.css`,
      method: "GET",
      requestHeaders: { Origin: "null", "Sec-Fetch-Site": "cross-site" },
      frame: { url: `${EDITOR_ORIGIN}/artifacts/demo.html` },
    });
    const previewCss = await runtime.handle(
      new Request(`${EDITOR_ORIGIN}/artifacts/styles.css`, { headers: previewCssHeaders }),
      context,
    );
    expect(previewCss.status).toBe(200);
    expect(previewCss.headers.get("content-security-policy")).toBe(
      `default-src 'none'; frame-ancestors 'self' ${DESKTOP_ORIGIN}`,
    );

    const previewEscalation = await runtime.handle(
      new Request(`${EDITOR_ORIGIN}/api/projects`, { headers: previewCssHeaders }),
      context,
    );
    expect(previewEscalation.status).toBe(403);

    // 6. Redirects outside or to restricted routes are blocked; safe internal redirects rewrite relative path only.
    for (const badRedirect of [
      "/artifacts/redirect-external",
      "/artifacts/redirect-proto-rel",
      "/artifacts/redirect-blocked-api",
    ]) {
      const resp = await runtime.handle(
        new Request(`${EDITOR_ORIGIN}${badRedirect}`, { headers: editorHeaders(badRedirect) }),
        context,
      );
      expect(resp.status, badRedirect).toBe(502);
      expect(resp.headers.get("location")).toBeNull();
    }
    const safeRedirect = await runtime.handle(
      new Request(`${EDITOR_ORIGIN}/artifacts/redirect-safe`, {
        headers: editorHeaders("/artifacts/redirect-safe"),
      }),
      context,
    );
    expect(safeRedirect.status).toBe(301);
    expect(safeRedirect.headers.get("location")).toBe("/artifacts/demo.html?v=1");

    // 7. SSE streams without buffering, forwards Last-Event-ID, and closes cleanly on client abort.
    const sseAbort = new AbortController();
    const sse = await runtime.handle(
      new Request(`${EDITOR_ORIGIN}/api/projects/p1/events`, {
        headers: editorHeaders("/api/projects/p1/events", "GET", { "Last-Event-ID": "evt-9" }),
        signal: sseAbort.signal,
      }),
      context,
    );
    expect(sse.status).toBe(200);
    expect(sse.headers.get("content-type")).toContain("text/event-stream");
    expect(sse.headers.get("cache-control")).toBe("no-cache, no-transform");
    expect(sse.headers.get("x-accel-buffering")).toBe("no");
    const reader = sse.body!.getReader();
    const firstChunk = await reader.read();
    expect(firstChunk.done).toBe(false);
    expect(new TextDecoder().decode(firstChunk.value)).toContain('"lastEventId":"evt-9"');
    sseAbort.abort();
    await reader.cancel().catch(() => {});

    // 8. stop() tears down daemon AND helper process with zero orphans while keeping OD_DATA_DIR intact.
    expect(pidAlive(health.pid)).toBe(true);
    expect(pidAlive(health.helperPid)).toBe(true);
    await runtime.stop();
    expect(pidAlive(health.pid)).toBe(false);
    expect(pidAlive(health.helperPid)).toBe(false);
    const persisted = JSON.parse(
      await NodeFSP.readFile(NodePath.join(dataRoot, "data", "projects.json"), "utf8"),
    ) as Array<{ name: string }>;
    expect(persisted.map((p) => p.name)).toEqual(["Safe Design"]);
  });

  it("refuses to launch when dataRoot is inside the checkout workspace", async () => {
    const root = await makeTempDir("od-rt-inside-");
    const workspace = await createFixtureWorkspace(root);
    const gate = createOpenDesignRequestGate();
    const runtime = createOpenDesignRuntime(NodePath.join(workspace, "nested-data"), { gate });
    activeRuntimes.push(runtime);

    const headers = gate.stamp({
      url: `${EDITOR_ORIGIN}/api/health`,
      method: "GET",
      requestHeaders: {},
      frame: { url: `${EDITOR_ORIGIN}/` },
    });
    const res = await runtime.handle(new Request(`${EDITOR_ORIGIN}/api/health`, { headers }), {
      workspace,
      node: process.execPath,
      origin: EDITOR_ORIGIN,
    });
    expect(res.status).toBe(503);
  });
});
