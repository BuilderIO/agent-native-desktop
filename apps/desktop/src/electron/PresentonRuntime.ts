// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-fetch, effecttsgo/global-timers -- Managed loopback runtime for the local Presenton stack (Next.js standalone + FastAPI), pure Node, no Electron dependency.
//
// Presenton is a full-stack app, not a static bundle. This module provisions a pinned,
// hash-verified `uv` plus a `uv`-managed CPython 3.11 to install the FastAPI backend from
// the pinned `uv.lock`, and at runtime supervises two local loopback processes:
//   - the Next.js 16 `output: "standalone"` frontend (`node <dist>/server.js`), and
//   - the FastAPI backend (`<venv>/bin/python server.py --port <loopback>`), SQLite only.
// Both bind 127.0.0.1 on random high ports, gated by upstream's desktop auth (a per-start
// >= 32-char token plus a host/origin allowlist). The launcher strips its own per-frame stamp
// before calling `handle`, so this module does not check renderer identity; it injects the
// desktop token when forwarding the authorized request (the browser never holds the secret),
// positively allowlists the editor's own endpoints, routes them to the right process the way
// upstream's nginx does, neutralizes cross-origin redirects, and serves `/app_data` and
// `/static` as inert content so uploaded HTML or JS can never run on the editor origin.
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodeNet from "node:net";
import * as NodePath from "node:path";
import { intelMac } from "./MacToolReleases.ts";
import { type ManagedLocalWebProcess, spawnLocalWebProcess } from "./LocalWebProcess.ts";
import { unpackPinnedTool, verifyTool } from "./T3BuildTools.ts";

const PRESENTON_REVISION = "604acf2e385e436367ee8179f1a7d47de44394ad";

const UV_VERSION = "0.9.7";
const uvRelease = intelMac
  ? {
      title: "uv",
      url: `https://github.com/astral-sh/uv/releases/download/${UV_VERSION}/uv-x86_64-apple-darwin.tar.gz`,
      bytes: 19_699_509,
      hash: "41946d87e1576c297d6d3cca88b089b6942b8777a5a25e70de1ef8c57b94b9cf",
      executable: "3b403ba4d102d763f5f461ae636064cfad79bad4ce444d42767dfb35ac352c29",
      entries: ["uv-x86_64-apple-darwin/uv"] as const,
    }
  : {
      title: "uv",
      url: `https://github.com/astral-sh/uv/releases/download/${UV_VERSION}/uv-aarch64-apple-darwin.tar.gz`,
      bytes: 18_372_336,
      hash: "35572b9619fc14d67fc1cd72582c3cfc5c9c66d97f310192e04f26fb3fe96005",
      executable: "862bd1f9fea130464860c5822732980ff1fddf2d9f5490480e43051540b97bf5",
      entries: ["uv-aarch64-apple-darwin/uv"] as const,
    };
const uvEntry = uvRelease.entries[0];

// spaCy model the backend's mem0 BM25 lemmatization loads at runtime (spaCy would otherwise
// try to pip-install it). Pinned wheel, fetched once at Get, never contacted at runtime.
const SPACY_MODEL_WHEEL =
  "https://github.com/explosion/spacy-models/releases/download/en_core_web_sm-3.8.0/en_core_web_sm-3.8.0-py3-none-any.whl";

const READY_MARKER = ".agent-native-presenton-ready";

const LOOPBACK_HOST = "127.0.0.1";
const DESKTOP_TOKEN_HEADER = "x-presenton-desktop-token";
const STARTUP_TIMEOUT_MS = 90_000;
const REQUEST_TIMEOUT_MS = 120_000;
const MAX_REQUEST_BODY_BYTES = 64 * 1024 * 1024;

const ALLOWED_METHODS = new Set(["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE"]);
const BODY_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"]);

// Request headers forwarded verbatim to the loopback. The desktop token is injected; cookies,
// forwarded-for, and the launcher's own stamp are never forwarded.
const FORWARDED_REQUEST_HEADERS = [
  "accept",
  "accept-language",
  "cache-control",
  "content-type",
  "if-modified-since",
  "if-none-match",
  "if-range",
  "last-event-id",
  "next-action",
  "next-router-prefetch",
  "next-router-segment-prefetch",
  "next-router-state-tree",
  "next-url",
  "range",
  "rsc",
] as const;

const SAFE_RESPONSE_HEADERS = [
  "accept-ranges",
  "cache-control",
  "content-disposition",
  "content-language",
  "content-length",
  "content-range",
  "content-type",
  "etag",
  "last-modified",
  "retry-after",
  "vary",
] as const;

const APP_SECURITY_HEADERS: Readonly<Record<string, string>> = {
  "Cross-Origin-Resource-Policy": "same-origin",
  "Referrer-Policy": "no-referrer",
  "X-Content-Type-Options": "nosniff",
};

// Served content that derives from uploads or conversions must never be active on the editor
// origin. These headers make such a response inert (no scripts, treated as a download).
const INERT_ASSET_HEADERS: Readonly<Record<string, string>> = {
  "Content-Security-Policy": "default-src 'none'; sandbox",
  "X-Content-Type-Options": "nosniff",
};
const INLINE_ASSET_CONTENT_TYPES = /^(?:image\/|font\/|application\/font|audio\/|video\/)/;

// Positive allowlist: only these path prefixes (exact for "/") reach a backend process.
const ALLOWED_EXACT = new Set([
  "/",
  "/favicon.ico",
  "/robots.txt",
  "/manifest.webmanifest",
  "/icon1.svg",
  "/icon2.png",
  "/apple-icon.png",
  "/openapi.json",
  "/api/user-config",
  "/api/runtime-config",
  "/api/has-required-key",
  "/api/telemetry-status",
  "/api/update-svg",
  "/api/upload-image",
  "/404.svg",
  "/Logo.png",
  "/Opacity.svg",
  "/Presenton_Splash.png",
  "/Smart.mp4",
  "/Standard.mp4",
  "/ai-star.svg",
  "/bg_chat.svg",
  "/card_bg.svg",
  "/chat-panel-background.svg",
  "/create_presentation.png",
  "/create_presentation_bg.png",
  "/create_presentation_card_1.png",
  "/create_presentation_card_2.png",
  "/create_presentation_card_3.png",
  "/discord.png",
  "/final_onboarding.png",
  "/frame.svg",
  "/image-markup.svg",
  "/image_mode.png",
  "/left-confetti.png",
  "/loading.gif",
  "/logo-white.png",
  "/logo-with-bg.png",
  "/pdf.svg",
  "/placeholder.jpg",
  "/placeholder.svg",
  "/pptx.svg",
  "/report.png",
  "/right-confetti.png",
  "/upload_icon.png",
  "/vector.svg",
]);
const ALLOWED_PREFIXES = [
  "/_next/",
  "/dashboard",
  "/dashboard-body/",
  "/dashboard-header/",
  "/presentation",
  "/outline",
  "/templates",
  "/template-preview",
  "/template-library/",
  "/custom-template",
  "/documents-preview",
  "/upload",
  "/settings",
  "/pdf-maker",
  "/docs",
  "/vendor/",
  "/figma/",
  "/figma-assets/",
  "/generate/",
  "/providers/",
  "/api/v1/ppt/",
  "/api/v1/auth/",
  "/api/v1/async_tasks/",
  "/api/v1/admin/",
  "/api/v2/ppt/",
  "/static/",
  "/app_data/images/",
  "/app_data/exports/",
  "/app_data/fonts/",
  "/app_data/templates/",
] as const;

// Deny layer, applied even inside an allowed prefix.
const BLOCKED_PATH_RULES: readonly RegExp[] = [
  /^\/mcp(?:\/|$)/, // page-local MCP endpoint (appmcp): off in the Store build.
  /^\/api\/v1\/webhook(?:\/|$)/, // outbound webhooks.
  /^\/api\/v1\/ppt\/community(?:\/|$)/, // remote community gallery.
  /^\/community(?:\/|$)/, // community page (disabled feature).
  /^\/app_data\/uploads(?:\/|$)/, // raw user uploads (potential active content).
  /^\/app_data\/pptx-to-html(?:\/|$)/, // converted HTML from uploads (active content).
  /^\/app_data\/pptx-to-json(?:\/|$)/,
];

// Paths served by FastAPI; everything else allowed goes to the Next standalone server.
const FASTAPI_PREFIXES = ["/api/v1/", "/api/v2/", "/static/", "/app_data/"] as const;
const FASTAPI_EXACT = new Set(["/docs", "/openapi.json"]);
// Inert-asset paths (uploaded or converted content served as files).
const INERT_PREFIXES = ["/static/", "/app_data/"] as const;

export interface PresentonRuntimeContext {
  /** The editable upstream checkout root (contains `servers/fastapi`, `servers/nextjs`). */
  readonly workspace: string;
  /** Absolute path to the launcher's pinned Node binary, for the standalone frontend server. */
  readonly node: string;
  /** The trusted guest origin this frame is served from (e.g. `t3code://presenton.artcraft.invalid`). */
  readonly origin: string;
  /** The assembled frontend dist directory; `server.js` sits at its root. */
  readonly dist: string;
}

export interface PresentonRuntime {
  handle(request: Request, context: PresentonRuntimeContext): Promise<Response>;
  stop(): Promise<void>;
}

function canonicalizePathname(rawPathname: string): string | null {
  if (!rawPathname.startsWith("/") || rawPathname.includes("//")) return null;
  if (/[\\\0]|%(?:00|2f|5c)/i.test(rawPathname)) return null;
  let decoded: string;
  try {
    decoded = decodeURIComponent(rawPathname);
  } catch {
    return null;
  }
  if (decoded.includes("\\") || decoded.includes("\0") || decoded.includes("//")) return null;
  const segments = decoded.split("/");
  if (segments.some((segment) => segment === "." || segment === "..")) return null;
  return decoded;
}

export function isBlockedPresentonPath(pathname: string): boolean {
  const canonical = canonicalizePathname(pathname);
  if (!canonical) return true;
  return BLOCKED_PATH_RULES.some((rule) => rule.test(canonical));
}

export function isAllowedPresentonPath(pathname: string): boolean {
  const canonical = canonicalizePathname(pathname);
  if (!canonical) return false;
  if (BLOCKED_PATH_RULES.some((rule) => rule.test(canonical))) return false;
  if (ALLOWED_EXACT.has(canonical)) return true;
  return ALLOWED_PREFIXES.some((prefix) => canonical === prefix || canonical.startsWith(prefix));
}

export function presentonRouteTarget(pathname: string): "fastapi" | "next" {
  if (FASTAPI_EXACT.has(pathname)) return "fastapi";
  return FASTAPI_PREFIXES.some((prefix) => pathname.startsWith(prefix)) ? "fastapi" : "next";
}

function isInertAssetPath(pathname: string): boolean {
  return INERT_PREFIXES.some((prefix) => pathname.startsWith(prefix));
}

function originOf(url: URL | null): string | null {
  if (!url || !url.host) return null;
  return url.protocol === "http:" ||
    url.protocol === "https:" ||
    url.protocol === "t3code:" ||
    url.protocol === "t3code-dev:"
    ? `${url.protocol}//${url.host.toLowerCase()}`
    : null;
}

/** Isolated environment shared by both processes. Nothing is read from the user's real home. */
export function presentonEnv(input: {
  readonly workspace: string;
  readonly dataRoot: string;
  readonly token: string;
  readonly fastapiPort: number;
  readonly nextPort: number;
}): Record<string, string> {
  const { workspace, dataRoot, token, fastapiPort, nextPort } = input;
  const home = NodePath.join(dataRoot, "home");
  const models = NodePath.join(dataRoot, "models");
  const loopbacks = `http://${LOOPBACK_HOST}:${fastapiPort},http://${LOOPBACK_HOST}:${nextPort}`;
  return {
    HOME: home,
    TMPDIR: NodePath.join(dataRoot, "tmp"),
    TEMP_DIRECTORY: NodePath.join(dataRoot, "tmp"),
    APP_DATA_DIRECTORY: NodePath.join(dataRoot, "app-data"),
    USER_CONFIG_PATH: NodePath.join(dataRoot, "app-data", "userConfig.json"),
    PRESENTON_APP_ROOT: workspace,
    // Models fetched once at Get, then offline forever.
    HF_HOME: NodePath.join(models, "hf"),
    FASTEMBED_CACHE_PATH: NodePath.join(models, "fastembed"),
    PRESENTON_FASTEMBED_ICON_CACHE_DIR: NodePath.join(models, "fastembed-icons"),
    HF_HUB_OFFLINE: "1",
    TRANSFORMERS_OFFLINE: "1",
    // Single-user desktop mode: no account, no onboarding. The token is SERVER-only; it is
    // never a NEXT_PUBLIC_* value, so Next does not inline it into the client bundle.
    PRESENTON_ELECTRON: "true",
    DISABLE_AUTH: "true",
    DISABLE_ANONYMOUS_TRACKING: "true",
    CAN_CHANGE_KEYS: "true",
    PRESENTON_DESKTOP_TOKEN: token,
    PRESENTON_DESKTOP_ORIGINS: loopbacks,
    // The Next server reaches FastAPI over loopback; the browser stays same-origin.
    FAST_API_INTERNAL_URL: `http://${LOOPBACK_HOST}:${fastapiPort}`,
    NEXT_PUBLIC_URL: `http://${LOOPBACK_HOST}:${nextPort}`,
    NEXT_TELEMETRY_DISABLED: "1",
    PATH: "/usr/bin:/bin:/usr/sbin:/sbin",
    LANG: "en_US.UTF-8",
  };
}

async function directory(path: string): Promise<string> {
  await NodeFSP.mkdir(path, { recursive: true, mode: 0o700 });
  return path;
}

async function readFileOrNull(path: string): Promise<string | null> {
  try {
    return await NodeFSP.readFile(path, "utf8");
  } catch {
    return null;
  }
}

/**
 * Install the FastAPI backend from the pinned `uv.lock` and warm the pinned model caches.
 * Idempotent: a ready marker short-circuits a warm start.
 */
export async function preparePresenton(
  workspace: string,
  dataRoot: string,
  node: string,
  signal: AbortSignal = new AbortController().signal,
): Promise<void> {
  void node; // the frontend build is the launcher's; kept in the signature for symmetry.
  const fastapiDir = NodePath.join(workspace, "servers", "fastapi");
  const marker = NodePath.join(fastapiDir, ".venv", READY_MARKER);
  const markerBody = `${PRESENTON_REVISION} uv${UV_VERSION}\n`;
  if ((await readFileOrNull(marker)) === markerBody) return;

  const toolsRoot = await directory(NodePath.join(dataRoot, "tools"));
  const uv = await installUv(toolsRoot, signal);
  const models = NodePath.join(dataRoot, "models");
  const uvCache = await directory(NodePath.join(dataRoot, "uv-cache"));
  const env: NodeJS.ProcessEnv = {
    PATH: "/usr/bin:/bin:/usr/sbin:/sbin",
    HOME: await directory(NodePath.join(dataRoot, "home")),
    UV_CACHE_DIR: uvCache,
    UV_PYTHON_INSTALL_DIR: await directory(NodePath.join(dataRoot, "python")),
    HF_HOME: await directory(NodePath.join(models, "hf")),
    FASTEMBED_CACHE_PATH: await directory(NodePath.join(models, "fastembed")),
    PRESENTON_FASTEMBED_ICON_CACHE_DIR: await directory(NodePath.join(models, "fastembed-icons")),
  };

  // 1. Resolve and install the locked backend dependencies into `.venv` with a managed 3.11.
  await runTool(uv, ["sync", "--frozen", "--no-dev", "--python", "3.11"], fastapiDir, env, signal);
  // 2. The spaCy model mem0 lemmatization needs.
  const py = NodePath.join(fastapiDir, ".venv", "bin", "python");
  await runTool(uv, ["pip", "install", "--python", py, SPACY_MODEL_WHEEL], fastapiDir, env, signal);
  // 3. Warm the FastEmbed / BM25 caches so the stack never reaches the network at runtime.
  await runTool(py, ["scripts/warm_fastembed_cache.py"], fastapiDir, env, signal);
  // 4. Drop the transient resolver cache; the installed venv and warmed models are enough.
  await NodeFSP.rm(uvCache, { recursive: true, force: true });

  await NodeFSP.writeFile(marker, markerBody);
}

async function installUv(toolsRoot: string, signal: AbortSignal): Promise<string> {
  const runtime = await directory(NodePath.join(toolsRoot, "uv"));
  const tool = NodePath.join(runtime, `${UV_VERSION}-${intelMac ? "x64" : "arm64"}`);
  try {
    await verifyTool(tool, uvRelease.executable, signal);
    return tool;
  } catch {
    // Missing or damaged: fetch the pinned release again.
  }
  const stage = await NodeFSP.mkdtemp(NodePath.join(runtime, ".setup-"));
  try {
    await unpackPinnedTool(stage, uvRelease, [uvEntry], signal);
    const extracted = NodePath.join(stage, uvEntry);
    await verifyTool(extracted, uvRelease.executable, signal);
    await NodeFSP.chmod(extracted, 0o700);
    await NodeFSP.rename(extracted, tool);
  } finally {
    await NodeFSP.rm(stage, { recursive: true, force: true });
  }
  return tool;
}

function runTool(
  program: string,
  args: readonly string[],
  cwd: string,
  env: NodeJS.ProcessEnv,
  signal: AbortSignal,
): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = NodeChildProcess.spawn(program, [...args], {
      cwd,
      stdio: ["ignore", "ignore", "pipe"],
      env: { ...env },
    });
    let stderr = "";
    child.stderr?.on("data", (chunk: Buffer) => {
      stderr = (stderr + chunk.toString("utf8")).slice(-4096);
    });
    const onAbort = () => child.kill("SIGKILL");
    signal.addEventListener("abort", onAbort, { once: true });
    child.once("error", (error) => {
      signal.removeEventListener("abort", onAbort);
      reject(error);
    });
    child.once("exit", (code) => {
      signal.removeEventListener("abort", onAbort);
      if (code === 0) resolve();
      else
        reject(
          new Error(`${NodePath.basename(program)} ${args[0] ?? ""} failed (${code}): ${stderr}`),
        );
    });
  });
}

interface StartedPresenton {
  readonly workspace: string;
  readonly dist: string;
  readonly fastapi: ManagedLocalWebProcess;
  readonly next: ManagedLocalWebProcess;
  readonly fastapiPort: number;
  readonly nextPort: number;
  readonly token: string;
}

export function createPresentonRuntime(dataRoot: string): PresentonRuntime {
  let starting: Promise<StartedPresenton> | undefined;
  let started: StartedPresenton | undefined;

  function alive(s: StartedPresenton): boolean {
    return !s.fastapi.hasExited() && !s.next.hasExited();
  }
  function current(context: PresentonRuntimeContext, s: StartedPresenton): boolean {
    return s.workspace === context.workspace && s.dist === context.dist && alive(s);
  }

  // Single-flight: parallel requests share one start, and a context change or a dead process
  // tears the old pair down before a fresh pair starts.
  async function ensureStarted(context: PresentonRuntimeContext): Promise<StartedPresenton> {
    if (started && current(context, started)) return started;
    if (starting) {
      const pending = await starting.catch(() => undefined);
      if (pending && current(context, pending)) return pending;
    }
    if (started && !current(context, started)) {
      const stale = started;
      started = undefined;
      await Promise.allSettled([stale.fastapi.stop(), stale.next.stop()]);
    }
    starting = start(context);
    try {
      started = await starting;
      return started;
    } finally {
      starting = undefined;
    }
  }

  async function start(context: PresentonRuntimeContext): Promise<StartedPresenton> {
    const fastapiDir = NodePath.join(context.workspace, "servers", "fastapi");
    const python = NodePath.join(fastapiDir, ".venv", "bin", "python");
    const fastapiPort = await allocateLoopbackPort();
    let nextPort = await allocateLoopbackPort();
    if (nextPort === fastapiPort) nextPort = await allocateLoopbackPort();
    const token = NodeCrypto.randomBytes(24).toString("hex"); // 48 chars, >= 32 required.
    const env = presentonEnv({
      workspace: context.workspace,
      dataRoot,
      token,
      fastapiPort,
      nextPort,
    });
    for (const key of [
      "HOME",
      "TMPDIR",
      "APP_DATA_DIRECTORY",
      "HF_HOME",
      "FASTEMBED_CACHE_PATH",
      "PRESENTON_FASTEMBED_ICON_CACHE_DIR",
    ] as const) {
      await directory(env[key]!);
    }

    const fastapi = spawnLocalWebProcess(
      python,
      ["server.py", "--port", String(fastapiPort), "--log-level", "warning"],
      { cwd: fastapiDir, env, stderr: "ignore" },
    );
    const next = spawnLocalWebProcess(context.node, ["server.js"], {
      cwd: context.dist,
      env: { ...env, PORT: String(nextPort), HOSTNAME: LOOPBACK_HOST, NODE_ENV: "production" },
      stderr: "ignore",
    });

    const deadline = AbortSignal.timeout(STARTUP_TIMEOUT_MS);
    try {
      await Promise.all([
        waitForHttp(
          `http://${LOOPBACK_HOST}:${fastapiPort}/openapi.json`,
          token,
          fastapi,
          deadline,
        ),
        waitForHttp(`http://${LOOPBACK_HOST}:${nextPort}/`, token, next, deadline),
      ]);
    } catch (error) {
      await Promise.allSettled([fastapi.stop(), next.stop()]);
      throw error;
    }
    return {
      workspace: context.workspace,
      dist: context.dist,
      fastapi,
      next,
      fastapiPort,
      nextPort,
      token,
    };
  }

  async function handle(request: Request, context: PresentonRuntimeContext): Promise<Response> {
    const trusted = originOf(URL.parse(context.origin));
    if (!trusted) return text(403, "Untrusted Presenton origin.");
    if (!ALLOWED_METHODS.has(request.method)) return text(405, "Method not allowed.");

    const requestUrl = URL.parse(request.url);
    if (!requestUrl || originOf(requestUrl) !== trusted)
      return text(403, "Cross-origin request refused.");
    const { pathname } = requestUrl;
    if (!isAllowedPresentonPath(pathname)) return text(404, "Not found.");

    // Bound the request body before touching the backend.
    const declared = Number(request.headers.get("content-length") ?? "");
    if (Number.isFinite(declared) && declared > MAX_REQUEST_BODY_BYTES)
      return text(413, "Request too large.");
    let body: ArrayBuffer | null = null;
    if (BODY_METHODS.has(request.method)) {
      body = await request.arrayBuffer();
      if (body.byteLength > MAX_REQUEST_BODY_BYTES) return text(413, "Request too large.");
    }

    let active: StartedPresenton;
    try {
      active = await ensureStarted(context);
    } catch {
      return text(503, "Presenton could not start.");
    }

    const port =
      presentonRouteTarget(pathname) === "fastapi" ? active.fastapiPort : active.nextPort;
    const target = `http://${LOOPBACK_HOST}:${port}${pathname}${requestUrl.search}`;
    const headers = new Headers();
    headers.set("host", `${LOOPBACK_HOST}:${port}`);
    headers.set("accept-encoding", "identity");
    headers.set(DESKTOP_TOKEN_HEADER, active.token); // injected: the browser never holds it.
    for (const name of FORWARDED_REQUEST_HEADERS) {
      const value = request.headers.get(name);
      if (value !== null) headers.set(name, value);
    }

    let upstream: Response;
    try {
      upstream = await fetch(target, {
        method: request.method,
        headers,
        body,
        redirect: "manual",
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
    } catch {
      return text(502, "Presenton is not responding.");
    }

    return sanitizeResponse(upstream, pathname);
  }

  async function stop(): Promise<void> {
    const active = started ?? (starting ? await starting.catch(() => undefined) : undefined);
    started = undefined;
    starting = undefined;
    if (active) await Promise.allSettled([active.fastapi.stop(), active.next.stop()]);
  }

  return { handle, stop };
}

// A loopback upstream response is rebuilt from an allowlist of headers, with any redirect
// confined to a same-origin relative path and uploaded/converted assets made inert.
function sanitizeResponse(upstream: Response, pathname: string): Response {
  const out = new Headers();
  for (const name of SAFE_RESPONSE_HEADERS) {
    const value = upstream.headers.get(name);
    if (value !== null) out.set(name, value);
  }
  for (const [k, v] of Object.entries(APP_SECURITY_HEADERS)) out.set(k, v);

  // No leaked redirects: keep only a relative, same-origin Location.
  let status = upstream.status;
  let bodyStream = upstream.body;
  if (status >= 300 && status < 400) {
    const location = upstream.headers.get("location");
    const relative = location ? toSameOriginRelative(location) : null;
    if (relative) out.set("location", relative);
    else {
      // Drop an opaque or cross-origin redirect entirely.
      status = 502;
      bodyStream = null;
    }
  }

  if (isInertAssetPath(pathname)) {
    for (const [k, v] of Object.entries(INERT_ASSET_HEADERS)) out.set(k, v);
    const type = out.get("content-type") ?? "";
    if (!INLINE_ASSET_CONTENT_TYPES.test(type)) out.set("content-disposition", "attachment");
  }

  if (status === 204 || status === 304 || upstream.status === 101) {
    return new Response(null, { status, headers: out });
  }
  return new Response(bodyStream, { status, headers: out });
}

function toSameOriginRelative(location: string): string | null {
  if (location.startsWith("/") && !location.startsWith("//")) return location;
  const parsed = URL.parse(location);
  if (parsed && parsed.hostname === LOOPBACK_HOST) return `${parsed.pathname}${parsed.search}`;
  return null;
}

function allocateLoopbackPort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = NodeNet.createServer();
    server.unref();
    server.once("error", reject);
    server.listen(0, LOOPBACK_HOST, () => {
      const address = server.address();
      const port = address && typeof address === "object" ? address.port : 0;
      server.close((closeError) => {
        if (closeError) reject(closeError);
        else if (port > 0) resolve(port);
        else reject(new Error("Could not allocate a loopback port."));
      });
    });
  });
}

function text(status: number, body: string): Response {
  return new Response(body, {
    status,
    headers: { "content-type": "text/plain; charset=utf-8", ...APP_SECURITY_HEADERS },
  });
}

async function waitForHttp(
  url: string,
  token: string,
  proc: ManagedLocalWebProcess,
  signal: AbortSignal,
): Promise<void> {
  for (;;) {
    if (signal.aborted) throw new Error(`Presenton did not start in time: ${url}`);
    if (proc.hasExited()) throw new Error(`Presenton process exited before ${url} was ready.`);
    const response = await fetch(url, {
      headers: { [DESKTOP_TOKEN_HEADER]: token },
      redirect: "manual",
      signal: AbortSignal.timeout(2_000),
    }).catch(() => undefined);
    if (response) {
      await response.body?.cancel();
      // Both the API (openapi.json) and the Next root answer < 400 once ready.
      if (response.status > 0 && response.status < 400) return;
    }
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
}
