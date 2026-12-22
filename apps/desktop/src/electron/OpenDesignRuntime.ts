// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-timers -- Managed loopback runtime for the local OpenDesign daemon (pure Node, no Electron dependency).
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";
import * as NodeHttp from "node:http";
import * as NodePath from "node:path";
import { type ManagedLocalWebProcess, spawnLocalWebProcess } from "./LocalWebProcess.ts";

export const OPENDESIGN_GUEST_HOST = "opendesign.artcraft.invalid";
export const OPENDESIGN_FRAME_HEADER = "x-agent-native-opendesign-frame";

const DESKTOP_HOST = "app";
const LOOPBACK_HOST = "127.0.0.1";
const LOOPBACK_AUTH_HEADER = "x-agent-native-od-auth";
const DEFAULT_STARTUP_TIMEOUT_MS = 30_000;
const DEFAULT_HEADERS_TIMEOUT_MS = 60_000;
const DEFAULT_MAX_BODY_BYTES = 64 * 1024 * 1024;
const GRACEFUL_SHUTDOWN_MS = 4_000;
const HELPER_GRACE_MS = 250;

const ALLOWED_METHODS = new Set(["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE"]);
const READ_METHODS = new Set(["GET", "HEAD"]);
const EMPTY_BODY_STATUSES = new Set([204, 205, 304]);

const FORWARDED_REQUEST_HEADERS = [
  "accept",
  "accept-language",
  "cache-control",
  "content-type",
  "if-modified-since",
  "if-none-match",
  "if-range",
  "last-event-id",
  "range",
  "x-od-workspace-id",
  "x-od-workspace-member-id",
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
] as const;

const API_SECURITY_HEADERS: Readonly<Record<string, string>> = {
  "Cache-Control": "no-store",
  "Content-Security-Policy": "default-src 'none'; frame-ancestors 'none'",
  "Cross-Origin-Resource-Policy": "same-origin",
  "Referrer-Policy": "no-referrer",
  "X-Content-Type-Options": "nosniff",
};

const BLOCKED_PROJECT_BODY_KEYS = new Set([
  "basedir",
  "folderpath",
  "linkeddirs",
  "localpath",
  "projectdir",
  "workingdir",
]);

// Positive key allowlist for PUT /api/app-config: only local UI preferences inside OD_DATA_DIR.
const ALLOWED_APP_CONFIG_KEYS = new Set([
  "designSystemId",
  "disabledDesignSystems",
  "disabledSkills",
  "language",
  "locale",
  "onboardingCompleted",
  "sidebarCollapsed",
  "skillId",
  "theme",
]);

interface AllowedRouteRule {
  readonly pattern: RegExp;
  readonly methods: ReadonlySet<string>;
  readonly previewAsset?: boolean;
  readonly forceActiveHtmlSandbox?: boolean;
}

const GET_HEAD = new Set(["GET", "HEAD"]);
const GET_HEAD_POST = new Set(["GET", "HEAD", "POST"]);
const GET_HEAD_PUT = new Set(["GET", "HEAD", "PUT"]);
const GET_HEAD_PATCH_DELETE = new Set(["GET", "HEAD", "PATCH", "DELETE"]);
const GET_HEAD_DELETE = new Set(["GET", "HEAD", "DELETE"]);
const GET_HEAD_POST_DELETE = new Set(["GET", "HEAD", "POST", "DELETE"]);
const POST_ONLY = new Set(["POST"]);
const PUT_ONLY = new Set(["PUT"]);
const PATCH_ONLY = new Set(["PATCH"]);
const PATCH_DELETE = new Set(["PATCH", "DELETE"]);
const DELETE_ONLY = new Set(["DELETE"]);

// Positive API allowlist: only local-storage design workspace routes inside OD_DATA_DIR.
// Anything not explicitly listed (host shells, CLI/agent runs, folder imports, native dialogs,
// daemon admin/diagnostics, MCP mutations, SSRF proxies, cloud OAuth/deploys) is denied by default.
const ALLOWED_ROUTE_RULES: readonly AllowedRouteRule[] = [
  // Static artifact and frame assets (read-only)
  { pattern: /^\/artifacts\/.+$/, methods: GET_HEAD, previewAsset: true },
  { pattern: /^\/frames\/.+$/, methods: GET_HEAD, previewAsset: true },

  // Health, version, boot metadata, and local UI config
  { pattern: /^\/api\/(?:health|ready|version|preview\/isolation)$/, methods: GET_HEAD },
  { pattern: /^\/api\/app-config$/, methods: GET_HEAD_PUT },
  {
    pattern:
      /^\/api\/(?:agents|active|analytics\/config|strategies\/od-next\/rollout|run-notices)$/,
    methods: GET_HEAD,
  },
  {
    pattern: /^\/api\/workspace\/(?:context|events|active)$/,
    methods: GET_HEAD,
  },

  // Read-only run history / SSE (never POST /api/runs, POST /api/chat, steer, or replay)
  {
    pattern: /^\/api\/runs(?:\/active-count|\/[^/]+(?:\/(?:events|result-package|genui))?)?$/,
    methods: GET_HEAD,
  },

  // Projects CRUD and local workspace files/folders/tabs/SSE inside OD_DATA_DIR
  { pattern: /^\/api\/projects$/, methods: GET_HEAD_POST },
  { pattern: /^\/api\/projects\/[^/]+$/, methods: GET_HEAD_PATCH_DELETE },
  { pattern: /^\/api\/projects\/[^/]+\/duplicate$/, methods: POST_ONLY },
  {
    pattern:
      /^\/api\/projects\/[^/]+\/(?:events|workspace-scope|search|design-token-suggestions|design-system-package-audit|preview-url|archive|export\/manifest|share-state|collab\/status|genui)$/,
    methods: GET_HEAD,
  },
  { pattern: /^\/api\/projects\/[^/]+\/tabs$/, methods: GET_HEAD_PUT },
  { pattern: /^\/api\/projects\/[^/]+\/folders$/, methods: GET_HEAD_POST_DELETE },
  { pattern: /^\/api\/projects\/[^/]+\/files$/, methods: GET_HEAD_POST },
  { pattern: /^\/api\/projects\/[^/]+\/files\/rename$/, methods: POST_ONLY },
  {
    pattern: /^\/api\/projects\/[^/]+\/files\/.+\/versions\/[^/]+\/restore$/,
    methods: POST_ONLY,
  },
  {
    pattern: /^\/api\/projects\/[^/]+\/files\/.+\/comment-identities\/prepare$/,
    methods: POST_ONLY,
  },
  { pattern: /^\/api\/projects\/[^/]+\/files\/.+$/, methods: GET_HEAD_DELETE },
  { pattern: /^\/api\/projects\/[^/]+\/text-preview\/.+$/, methods: GET_HEAD },
  { pattern: /^\/api\/projects\/[^/]+\/preview\/[^/]+\/renew$/, methods: POST_ONLY },
  {
    pattern: /^\/api\/projects\/[^/]+\/preview\/[^/]+\/.+$/,
    methods: GET_HEAD,
    previewAsset: true,
  },
  { pattern: /^\/api\/projects\/[^/]+\/raw\/.+$/, methods: GET_HEAD, previewAsset: true },
  { pattern: /^\/api\/projects\/[^/]+\/raw\/.+$/, methods: DELETE_ONLY },
  { pattern: /^\/api\/projects\/[^/]+\/(?:upload|figma\/import|submissions)$/, methods: POST_ONLY },
  { pattern: /^\/api\/projects\/[^/]+\/presence$/, methods: GET_HEAD },
  { pattern: /^\/api\/projects\/[^/]+\/presence\/(?:heartbeat|leave)$/, methods: POST_ONLY },

  // Conversations, messages, and design comments
  { pattern: /^\/api\/projects\/[^/]+\/conversations$/, methods: GET_HEAD_POST },
  { pattern: /^\/api\/projects\/[^/]+\/conversations\/[^/]+$/, methods: PATCH_DELETE },
  {
    pattern: /^\/api\/projects\/[^/]+\/conversations\/[^/]+\/messages$/,
    methods: GET_HEAD,
  },
  {
    pattern: /^\/api\/projects\/[^/]+\/conversations\/[^/]+\/messages\/[^/]+$/,
    methods: PUT_ONLY,
  },
  {
    pattern: /^\/api\/projects\/[^/]+\/conversations\/[^/]+\/messages\/[^/]+\/artifacts$/,
    methods: GET_HEAD,
  },
  {
    pattern: /^\/api\/projects\/[^/]+\/conversations\/[^/]+\/comments$/,
    methods: GET_HEAD_POST,
  },
  {
    pattern: /^\/api\/projects\/[^/]+\/conversations\/[^/]+\/comments\/[^/]+$/,
    methods: PATCH_DELETE,
  },
  {
    pattern: /^\/api\/projects\/[^/]+\/conversations\/[^/]+\/comments\/[^/]+\/(?:anchor|reorder)$/,
    methods: PATCH_ONLY,
  },
  { pattern: /^\/api\/projects\/[^/]+\/comments\/read$/, methods: GET_HEAD_PUT },
  { pattern: /^\/api\/projects\/[^/]+\/comments\/align$/, methods: POST_ONLY },

  // Local artifacts, snapshots, uploads, and live-artifact reads
  { pattern: /^\/api\/(?:upload|artifacts\/save|artifacts\/lint)$/, methods: POST_ONLY },
  {
    pattern: /^\/api\/projects\/[^/]+\/chat-artifact-snapshots\/[^/]+$/,
    methods: GET_HEAD,
  },
  {
    pattern: /^\/api\/projects\/[^/]+\/chat-artifact-snapshots\/[^/]+\/content$/,
    methods: GET_HEAD,
    previewAsset: true,
    forceActiveHtmlSandbox: true,
  },
  {
    pattern: /^\/api\/projects\/[^/]+\/chat-artifact-snapshots\/[^/]+\/thumbnail$/,
    methods: GET_HEAD,
    previewAsset: true,
  },
  {
    pattern: /^\/api\/projects\/[^/]+\/workspace-artifacts\/[^/]+$/,
    methods: GET_HEAD,
  },
  { pattern: /^\/api\/live-artifacts(?:\/[^/]+(?:\/refreshes)?)?$/, methods: GET_HEAD },
  {
    pattern: /^\/api\/live-artifacts\/[^/]+\/preview$/,
    methods: GET_HEAD,
    previewAsset: true,
    forceActiveHtmlSandbox: true,
  },

  // Local templates
  { pattern: /^\/api\/templates$/, methods: GET_HEAD_POST },
  { pattern: /^\/api\/templates\/[^/]+$/, methods: GET_HEAD_DELETE },
  { pattern: /^\/api\/design-templates(?:\/[^/]+)?$/, methods: GET_HEAD },
  { pattern: /^\/api\/prompt-templates(?:\/[^/]+\/[^/]+)?$/, methods: GET_HEAD },

  // Read-only local catalogs (atoms, skills, craft, design systems, brands, plugins, library, pets, memory, media)
  { pattern: /^\/api\/atoms(?:\/[^/]+)?$/, methods: GET_HEAD },
  { pattern: /^\/api\/craft(?:\/[^/]+)?$/, methods: GET_HEAD },
  { pattern: /^\/api\/skills(?:\/[^/]+(?:\/files)?)?$/, methods: GET_HEAD },
  {
    pattern: /^\/api\/skills\/[^/]+\/example$/,
    methods: GET_HEAD,
    previewAsset: true,
    forceActiveHtmlSandbox: true,
  },
  { pattern: /^\/api\/skills\/[^/]+\/assets\/.+$/, methods: GET_HEAD, previewAsset: true },
  {
    pattern: /^\/api\/design-systems(?:\/[^/]+(?:\/(?:revisions|files|file|archive))?)?$/,
    methods: GET_HEAD,
  },
  {
    pattern: /^\/api\/design-systems\/[^/]+\/(?:preview|showcase)$/,
    methods: GET_HEAD,
    previewAsset: true,
    forceActiveHtmlSandbox: true,
  },
  {
    pattern: /^\/api\/design-systems\/[^/]+\/static$/,
    methods: GET_HEAD,
    previewAsset: true,
  },
  { pattern: /^\/api\/brands(?:\/[^/]+)?$/, methods: GET_HEAD },
  { pattern: /^\/api\/brands\/[^/]+\/logo$/, methods: GET_HEAD, previewAsset: true },
  {
    pattern: /^\/api\/plugins(?:\/stats|\/[^/]+)?$/,
    methods: GET_HEAD,
  },
  {
    pattern: /^\/api\/plugins\/[^/]+\/(?:preview|example\/[^/]+)$/,
    methods: GET_HEAD,
    previewAsset: true,
    forceActiveHtmlSandbox: true,
  },
  { pattern: /^\/api\/plugins\/[^/]+\/asset\/.+$/, methods: GET_HEAD, previewAsset: true },
  {
    pattern:
      /^\/api\/(?:applied-plugins(?:\/[^/]+)?|projects\/[^/]+\/(?:applied-plugins|plugin-candidates|media\/tasks))$/,
    methods: GET_HEAD,
  },
  {
    pattern: /^\/api\/library\/(?:connection|events|assets(?:\/[^/]+(?:\/(?:figma|element))?)?)$/,
    methods: GET_HEAD,
  },
  {
    pattern: /^\/api\/library\/assets\/[^/]+\/raw$/,
    methods: GET_HEAD,
    previewAsset: true,
  },
  { pattern: /^\/api\/codex-pets$/, methods: GET_HEAD },
  { pattern: /^\/api\/codex-pets\/[^/]+\/spritesheet$/, methods: GET_HEAD, previewAsset: true },
  { pattern: /^\/api\/memory(?:\/tree|\/events|\/[^/]+)?$/, methods: GET_HEAD },
  {
    pattern:
      /^\/api\/(?:media\/(?:models|config)|routines|automation-templates|automation-proposals|orbit\/status)$/,
    methods: GET_HEAD,
  },
];

// Bootstrap runs inside the managed Node 24 child under LocalWebProcess. It reads and immediately
// deletes the one-time 0600 auth file, calls upstream startServer on an ephemeral loopback port,
// and wraps every incoming HTTP request with constant-time token verification before announcing
// the bound port over stderr (never printing the secret).
const DAEMON_BOOTSTRAP_SCRIPT = `
const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const { pathToFileURL } = require("node:url");

const authFile = process.env.OD_BOOTSTRAP_AUTH_FILE;
delete process.env.OD_BOOTSTRAP_AUTH_FILE;
if (!authFile) process.exit(2);

let config;
try {
  config = JSON.parse(fs.readFileSync(authFile, "utf8"));
} finally {
  try { fs.unlinkSync(authFile); } catch {}
}

if (
  !config ||
  typeof config.token !== "string" ||
  !config.token ||
  typeof config.readyMarker !== "string" ||
  !config.readyMarker ||
  typeof config.serverEntry !== "string"
) {
  process.exit(2);
}

const expectedDigest = crypto.createHash("sha256").update(config.token).digest();
const authHeader = ${JSON.stringify(LOOPBACK_AUTH_HEADER)};
const readyMarker = config.readyMarker;
const serverEntry = config.serverEntry;
config.token = "";

let activeServer = null;
let activeShutdown = null;
let closing = false;

async function shutdownAndExit(code) {
  if (closing) return;
  closing = true;
  const forceTimer = setTimeout(() => process.exit(code), 3000);
  forceTimer.unref();
  try {
    if (activeServer) {
      activeServer.closeAllConnections?.();
      await new Promise((resolve) => activeServer.close(() => resolve()));
    }
    if (typeof activeShutdown === "function") {
      await activeShutdown();
    }
  } catch {
    // Best-effort graceful shutdown; supervisor guarantees group teardown.
  } finally {
    clearTimeout(forceTimer);
    process.exit(code);
  }
}

process.on("SIGTERM", () => { void shutdownAndExit(0); });
process.on("SIGINT", () => { void shutdownAndExit(0); });

(async () => {
  const mod = await import(pathToFileURL(serverEntry).href);
  if (typeof mod.startServer !== "function") {
    throw new Error("OpenDesign server module does not export startServer.");
  }
  const started = await mod.startServer({
    port: 0,
    host: "127.0.0.1",
    returnServer: true,
    staticDir: path.join(process.env.OD_DATA_DIR || ".", "__disabled_static__"),
  });
  const server = started && started.server;
  if (!server || typeof server.address !== "function") {
    throw new Error("OpenDesign startServer did not return an HTTP server.");
  }
  activeServer = server;
  activeShutdown = started.shutdown;

  const address = server.address();
  const host = address && typeof address === "object" ? address.address : null;
  const port = address && typeof address === "object" ? address.port : null;
  if (
    (host !== "127.0.0.1" && host !== "::ffff:127.0.0.1") ||
    !Number.isInteger(port) ||
    port < 1 ||
    port > 65535
  ) {
    throw new Error("OpenDesign server did not bind to a private loopback port.");
  }

  const upstreamListeners = server.listeners("request");
  server.removeAllListeners("request");
  server.on("request", (req, res) => {
    const raw = req.headers[authHeader];
    const presented = Array.isArray(raw) ? raw[0] : raw;
    if (typeof presented !== "string" || presented.length === 0) {
      res.statusCode = 401;
      res.setHeader("Content-Type", "application/json; charset=utf-8");
      res.setHeader("Cache-Control", "no-store");
      res.end('{"error":"unauthorized"}');
      return;
    }
    const actualDigest = crypto.createHash("sha256").update(presented).digest();
    if (!crypto.timingSafeEqual(actualDigest, expectedDigest)) {
      res.statusCode = 401;
      res.setHeader("Content-Type", "application/json; charset=utf-8");
      res.setHeader("Cache-Control", "no-store");
      res.end('{"error":"unauthorized"}');
      return;
    }
    delete req.headers[authHeader];
    for (const listener of upstreamListeners) {
      listener.call(server, req, res);
    }
  });

  server.removeAllListeners("upgrade");
  server.on("upgrade", (_req, socket) => {
    socket.end("HTTP/1.1 403 Forbidden\\r\\nConnection: close\\r\\n\\r\\n");
    socket.destroy();
  });

  process.stderr.write(readyMarker + JSON.stringify({ port, pid: process.pid }) + "\\n");
})().catch(() => {
  void shutdownAndExit(1);
});
`;

export interface OpenDesignGateRequestDetails {
  readonly url: string;
  readonly method?: string | undefined;
  readonly requestHeaders: Record<string, string>;
  readonly frame?:
    | {
        readonly url?: string | undefined;
        readonly parent?: { readonly url?: string | undefined } | null | undefined;
      }
    | null
    | undefined;
}

export type OpenDesignGateScope = "editor" | "preview";

export interface OpenDesignRequestGate {
  /** Strips any page-supplied claim, then stamps only trusted OpenDesign backend requests. */
  stamp(details: OpenDesignGateRequestDetails): Record<string, string>;
  /** Returns the authorized scope for a stamped request, or null if untrusted. */
  authorize(request: Request): OpenDesignGateScope | null;
}

export interface OpenDesignRuntimeContext {
  readonly workspace: string;
  readonly node: string;
  readonly origin: string;
}

export interface OpenDesignRuntime {
  handle(request: Request, context: OpenDesignRuntimeContext): Promise<Response>;
  stop(): Promise<void>;
}

export interface OpenDesignRuntimeOptions {
  readonly gate?: OpenDesignRequestGate;
  readonly startupTimeoutMs?: number;
  readonly headersTimeoutMs?: number;
  readonly maxBodyBytes?: number;
  readonly spawnProcess?: typeof spawnLocalWebProcess;
}

export interface OpenDesignEnvRoots {
  readonly home: string;
  readonly dataDir: string;
  readonly xdgData: string;
  readonly xdgConfig: string;
  readonly xdgState: string;
  readonly xdgCache: string;
  readonly tmpDir: string;
  readonly authFile: string;
}

export type OpenDesignRouteDecision =
  | {
      readonly allowed: true;
      readonly previewAsset: boolean;
      readonly forceActiveHtmlSandbox: boolean;
    }
  | { readonly allowed: false; readonly status: number; readonly reason: string };

interface RunningDaemon {
  readonly workspace: string;
  readonly rawWorkspace: string;
  readonly node: string;
  readonly rawNode: string;
  readonly port: number;
  readonly authToken: string;
  readonly process: ManagedLocalWebProcess;
}

function originOf(url: URL | null): string | null {
  return url && url.host && /^[a-z][a-z0-9+.-]*:$/.test(url.protocol)
    ? `${url.protocol}//${url.host.toLowerCase()}`
    : null;
}

function sha256(value: string): Buffer {
  return NodeCrypto.createHash("sha256").update(value).digest();
}

export function isOpenDesignBackendPath(pathname: string): boolean {
  return (
    pathname.startsWith("/api/") ||
    pathname.startsWith("/artifacts/") ||
    pathname.startsWith("/frames/")
  );
}

function canonicalizeRequestPath(rawPathname: string): string | null {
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

function normalizeRouteKey(decodedPath: string): string {
  const lowered = decodedPath.toLowerCase();
  return lowered.length > 1 && lowered.endsWith("/") ? lowered.slice(0, -1) : lowered;
}

function isPreviewAssetRoute(rawPathname: string): boolean {
  const decision = evaluateOpenDesignRoute("GET", rawPathname);
  return decision.allowed && decision.previewAsset;
}

export function evaluateOpenDesignRoute(
  method: string,
  rawPathname: string,
): OpenDesignRouteDecision {
  const upperMethod = method.toUpperCase();
  if (!ALLOWED_METHODS.has(upperMethod)) {
    return { allowed: false, status: 405, reason: "Method not allowed." };
  }
  const decoded = canonicalizeRequestPath(rawPathname);
  if (!decoded) {
    return { allowed: false, status: 400, reason: "Invalid request path." };
  }
  const lower = decoded.toLowerCase();
  if (!isOpenDesignBackendPath(lower)) {
    return { allowed: false, status: 404, reason: "Not found." };
  }
  const key = normalizeRouteKey(decoded);

  let pathMatchedOtherMethod = false;
  for (const rule of ALLOWED_ROUTE_RULES) {
    if (!rule.pattern.test(key)) continue;
    if (rule.methods.has(upperMethod)) {
      return {
        allowed: true,
        previewAsset: rule.previewAsset === true,
        forceActiveHtmlSandbox: rule.forceActiveHtmlSandbox === true,
      };
    }
    pathMatchedOtherMethod = true;
  }

  if (pathMatchedOtherMethod && (lower.startsWith("/artifacts/") || lower.startsWith("/frames/"))) {
    return { allowed: false, status: 405, reason: "Method not allowed." };
  }
  return {
    allowed: false,
    status: 403,
    reason: "This OpenDesign endpoint is restricted.",
  };
}

export function createOpenDesignRequestGate(): OpenDesignRequestGate {
  const editorSecret = NodeCrypto.randomBytes(32).toString("base64url");
  const previewSecret = NodeCrypto.randomBytes(32).toString("base64url");
  const editorDigest = sha256(editorSecret);
  const previewDigest = sha256(previewSecret);

  return {
    stamp(details) {
      const requestHeaders: Record<string, string> = {};
      for (const [name, value] of Object.entries(details.requestHeaders)) {
        if (name.toLowerCase() !== OPENDESIGN_FRAME_HEADER) requestHeaders[name] = value;
      }

      const target = URL.parse(details.url);
      if (!target || target.hostname.toLowerCase() !== OPENDESIGN_GUEST_HOST) {
        return requestHeaders;
      }
      const targetOrigin = originOf(target);
      const targetDecoded = canonicalizeRequestPath(target.pathname);
      if (!targetOrigin || !targetDecoded) return requestHeaders;
      const targetLower = targetDecoded.toLowerCase();
      if (!isOpenDesignBackendPath(targetLower)) return requestHeaders;

      const rawFrameUrl = details.frame?.url;
      const frameUrl = rawFrameUrl ? URL.parse(rawFrameUrl) : null;
      const frameOrigin = originOf(frameUrl);
      const frameDecoded = frameUrl ? canonicalizeRequestPath(frameUrl.pathname || "/") : null;

      // Trusted OpenDesign editor document (never an artifact/preview document).
      if (
        frameOrigin === targetOrigin &&
        frameDecoded !== null &&
        !isOpenDesignBackendPath(frameDecoded.toLowerCase())
      ) {
        requestHeaders[OPENDESIGN_FRAME_HEADER] = editorSecret;
        return requestHeaders;
      }

      // Read-only preview/artifact subresources or initial sub-iframe navigations spawned by the editor.
      const method = details.method?.toUpperCase();
      const isRead = method === undefined || READ_METHODS.has(method);
      if (!isRead || !isPreviewAssetRoute(target.pathname)) {
        return requestHeaders;
      }

      if (frameOrigin === targetOrigin && frameUrl && isPreviewAssetRoute(frameUrl.pathname)) {
        requestHeaders[OPENDESIGN_FRAME_HEADER] = previewSecret;
        return requestHeaders;
      }

      const isUncommittedSubframe = !rawFrameUrl || rawFrameUrl === "about:blank";
      const parentUrl =
        isUncommittedSubframe && details.frame?.parent?.url
          ? URL.parse(details.frame.parent.url)
          : null;
      const parentDecoded = parentUrl ? canonicalizeRequestPath(parentUrl.pathname || "/") : null;
      if (
        originOf(parentUrl) === targetOrigin &&
        parentDecoded !== null &&
        !isOpenDesignBackendPath(parentDecoded.toLowerCase())
      ) {
        requestHeaders[OPENDESIGN_FRAME_HEADER] = previewSecret;
      }

      return requestHeaders;
    },

    authorize(request) {
      const claim = request.headers.get(OPENDESIGN_FRAME_HEADER);
      if (!claim) return null;
      const digest = sha256(claim);
      if (NodeCrypto.timingSafeEqual(digest, editorDigest)) return "editor";
      if (NodeCrypto.timingSafeEqual(digest, previewDigest)) return "preview";
      return null;
    },
  };
}

export const openDesignRequestGate = createOpenDesignRequestGate();

// Clean, isolated daemon environment with zero inherited personal variables or user PATH entries.
// Omit nodeBinDir from PATH so sibling global CLIs next to Node (e.g. nvm/homebrew) are never probed.
export function openDesignEnv(roots: OpenDesignEnvRoots): Record<string, string> {
  return {
    HOME: roots.home,
    USERPROFILE: roots.home,
    XDG_DATA_HOME: roots.xdgData,
    XDG_CONFIG_HOME: roots.xdgConfig,
    XDG_STATE_HOME: roots.xdgState,
    XDG_CACHE_HOME: roots.xdgCache,
    TMPDIR: roots.tmpDir,
    TEMP: roots.tmpDir,
    TMP: roots.tmpDir,
    PATH: "/usr/bin:/bin:/usr/sbin:/sbin",
    LANG: "en_US.UTF-8",
    NODE_ENV: "production",
    DO_NOT_TRACK: "1",
    OD_DATA_DIR: roots.dataDir,
    OD_BIND_HOST: LOOPBACK_HOST,
    OD_PORT: "0",
    OD_SANDBOX_MODE: "1",
    OD_REQUIRE_DESKTOP_AUTH: "1",
    OD_METRICS_ENDPOINT: "disabled",
    OD_TELEMETRY_DISABLED: "1",
    OD_DISABLE_UPDATE_CHECK: "1",
    OD_NO_TELEMETRY: "1",
    OD_SNAPSHOT_GC_INTERVAL_MS: "0",
    OD_BOOTSTRAP_AUTH_FILE: roots.authFile,
  };
}

function isPathInside(root: string, candidate: string): boolean {
  const rel = NodePath.relative(root, candidate);
  return rel === "" || (!rel.startsWith("..") && !NodePath.isAbsolute(rel));
}

async function ensurePrivateDirectory(dir: string): Promise<string> {
  await NodeFSP.mkdir(dir, { recursive: true, mode: 0o700 });
  const info = await NodeFSP.lstat(dir);
  if (!info.isDirectory()) throw new Error("Invalid OpenDesign directory.");
  return NodeFSP.realpath(dir);
}

function jsonResponse(
  status: number,
  body: unknown,
  extraHeaders?: Readonly<Record<string, string>>,
): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      ...API_SECURITY_HEADERS,
      "Content-Type": "application/json; charset=utf-8",
      ...extraHeaders,
    },
  });
}

function parseTrustedOrigins(
  rawOrigin: string,
): { readonly editorOrigin: string; readonly desktopOrigin: string } | null {
  const parsed = URL.parse(rawOrigin);
  if (!parsed) return null;
  if (
    parsed.username ||
    parsed.password ||
    parsed.search ||
    parsed.hash ||
    (parsed.pathname !== "" && parsed.pathname !== "/")
  ) {
    return null;
  }
  if (parsed.hostname.toLowerCase() !== OPENDESIGN_GUEST_HOST) return null;
  const editorOrigin = originOf(parsed);
  if (!editorOrigin) return null;
  return {
    editorOrigin,
    desktopOrigin: `${parsed.protocol}//${DESKTOP_HOST}`,
  };
}

function checkSameOriginHeaders(
  request: Request,
  expectedOrigin: string,
  scope: OpenDesignGateScope,
  previewAsset: boolean,
  method: string,
): boolean {
  const allowSandboxedPreviewRead = scope === "preview" && previewAsset && READ_METHODS.has(method);

  const originHeader = request.headers.get("origin");
  if (originHeader !== null) {
    const normalized = originHeader.trim().toLowerCase();
    if (normalized === "null") {
      if (!allowSandboxedPreviewRead) return false;
    } else if (originOf(URL.parse(originHeader)) !== expectedOrigin) {
      return false;
    }
  }

  const fetchSite = request.headers.get("sec-fetch-site");
  if (fetchSite !== null) {
    const normalized = fetchSite.trim().toLowerCase();
    const allowedSite =
      normalized === "same-origin" ||
      normalized === "none" ||
      (allowSandboxedPreviewRead && normalized === "cross-site");
    if (!allowedSite) return false;
  }

  const referer = request.headers.get("referer");
  if (referer !== null && referer.trim().length > 0) {
    if (originOf(URL.parse(referer)) !== expectedOrigin) return false;
  }

  return true;
}

function hasBlockedProjectKey(value: unknown): boolean {
  if (!value || typeof value !== "object") return false;
  if (Array.isArray(value)) {
    return value.some(hasBlockedProjectKey);
  }
  for (const [key, entry] of Object.entries(value)) {
    const lowerKey = key.toLowerCase();
    if (BLOCKED_PROJECT_BODY_KEYS.has(lowerKey)) return true;
    if (
      lowerKey === "locationid" &&
      entry !== null &&
      entry !== undefined &&
      entry !== "" &&
      entry !== "built-in"
    ) {
      return true;
    }
    if (hasBlockedProjectKey(entry)) return true;
  }
  return false;
}

async function readBoundedBody(
  request: Request,
  maxBytes: number,
): Promise<
  { readonly ok: true; readonly body: Buffer } | { readonly ok: false; readonly status: number }
> {
  const declared = request.headers.get("content-length");
  if (declared !== null) {
    const parsed = Number(declared);
    if (Number.isFinite(parsed) && parsed > maxBytes) {
      return { ok: false, status: 413 };
    }
  }
  if (!request.body) return { ok: true, body: Buffer.alloc(0) };

  const reader = request.body.getReader();
  const chunks: Buffer[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => {});
        return { ok: false, status: 413 };
      }
      chunks.push(Buffer.from(value.buffer, value.byteOffset, value.byteLength));
    }
  } finally {
    reader.releaseLock();
  }
  return { ok: true, body: chunks.length === 1 ? chunks[0]! : Buffer.concat(chunks, total) };
}

function validateGuardedJsonBody(
  method: string,
  routeKey: string,
  body: Buffer,
):
  | { readonly ok: true }
  | { readonly ok: false; readonly status: number; readonly message: string } {
  const isProjectMutation =
    (method === "POST" && routeKey === "/api/projects") ||
    (method === "PATCH" && /^\/api\/projects\/[^/]+$/.test(routeKey));
  const isAppConfigMutation = method === "PUT" && routeKey === "/api/app-config";
  if (!isProjectMutation && !isAppConfigMutation) return { ok: true };
  if (body.byteLength === 0) return { ok: true };

  let parsed: unknown;
  try {
    parsed = JSON.parse(body.toString("utf8"));
  } catch {
    return { ok: false, status: 400, message: "Invalid JSON request body." };
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return { ok: false, status: 400, message: "Expected a JSON object body." };
  }
  if (isProjectMutation && hasBlockedProjectKey(parsed)) {
    return {
      ok: false,
      status: 403,
      message: "Binding projects to arbitrary host paths is disabled.",
    };
  }
  if (isAppConfigMutation) {
    for (const key of Object.keys(parsed)) {
      if (!ALLOWED_APP_CONFIG_KEYS.has(key)) {
        return {
          ok: false,
          status: 403,
          message: "Modifying privileged daemon configuration is disabled.",
        };
      }
    }
  }
  return { ok: true };
}

function probeReady(port: number, authToken: string, signal: AbortSignal): Promise<boolean> {
  return new Promise<boolean>((resolve) => {
    const req = NodeHttp.request(
      {
        hostname: LOOPBACK_HOST,
        port,
        path: "/api/ready",
        method: "GET",
        headers: {
          host: `${LOOPBACK_HOST}:${port}`,
          [LOOPBACK_AUTH_HEADER]: authToken,
        },
        signal,
      },
      (res) => {
        res.resume();
        resolve(res.statusCode === 200);
      },
    );
    req.setTimeout(2_000, () => req.destroy());
    req.on("error", () => resolve(false));
    req.end();
  });
}

function waitForReadyPort(
  managed: ManagedLocalWebProcess,
  readyMarker: string,
  signal: AbortSignal,
): Promise<{ readonly port: number; readonly pid: number }> {
  return new Promise((resolve, reject) => {
    const stderr = managed.stderr;
    if (!stderr) {
      reject(new Error("OpenDesign supervisor did not expose stderr readiness channel."));
      return;
    }

    let settled = false;
    let buffer = "";

    const cleanup = () => {
      signal.removeEventListener("abort", onAbort);
      stderr.removeListener("data", onData);
      stderr.removeListener("end", onEnd);
      stderr.removeListener("close", onEnd);
    };

    const fail = (error: unknown) => {
      if (settled) return;
      settled = true;
      cleanup();
      // Keep draining stderr until process exit so a chatty daemon never stalls on a full pipe.
      stderr.resume();
      reject(error instanceof Error ? error : new Error(String(error)));
    };

    const succeed = (result: { readonly port: number; readonly pid: number }) => {
      if (settled) return;
      settled = true;
      cleanup();
      stderr.resume();
      resolve(result);
    };

    const onAbort = () => fail(signal.reason ?? new Error("OpenDesign startup aborted."));
    const onEnd = () => fail(new Error("OpenDesign backend stopped before becoming ready."));

    const onData = (chunk: Buffer | string) => {
      buffer += typeof chunk === "string" ? chunk : chunk.toString("utf8");
      let nl = buffer.indexOf("\n");
      while (nl !== -1) {
        const line = buffer.slice(0, nl).trim();
        buffer = buffer.slice(nl + 1);
        if (line.startsWith(readyMarker)) {
          try {
            const parsed: unknown = JSON.parse(line.slice(readyMarker.length));
            if (
              parsed &&
              typeof parsed === "object" &&
              "port" in parsed &&
              "pid" in parsed &&
              typeof parsed.port === "number" &&
              Number.isInteger(parsed.port) &&
              parsed.port >= 1 &&
              parsed.port <= 65535 &&
              typeof parsed.pid === "number" &&
              Number.isInteger(parsed.pid) &&
              parsed.pid > 0
            ) {
              succeed({ port: parsed.port, pid: parsed.pid });
              return;
            }
          } catch {
            // Ignore malformed line and fail if daemon exits or times out.
          }
        }
        nl = buffer.indexOf("\n");
      }
      if (buffer.length > 65_536) {
        buffer = buffer.slice(-4096);
      }
    };

    if (signal.aborted) {
      onAbort();
      return;
    }
    signal.addEventListener("abort", onAbort, { once: true });
    stderr.on("data", onData);
    stderr.once("end", onEnd);
    stderr.once("close", onEnd);
    void managed.exited.then(() => {
      if (!settled) onEnd();
    });
  });
}

function buildSafeUpstreamHeaders(
  request: Request,
  port: number,
  authToken: string,
  bodyLength: number | undefined,
): NodeHttp.OutgoingHttpHeaders {
  const out: NodeHttp.OutgoingHttpHeaders = {
    host: `${LOOPBACK_HOST}:${port}`,
    "accept-encoding": "identity",
    [LOOPBACK_AUTH_HEADER]: authToken,
  };
  for (const name of FORWARDED_REQUEST_HEADERS) {
    const value = request.headers.get(name);
    if (value !== null) out[name] = value;
  }
  if (bodyLength !== undefined) {
    out["content-length"] = String(bodyLength);
  }
  return out;
}

function sanitizeRedirectLocation(
  location: string | undefined,
  port: number,
  requestPath: string,
): string | null {
  if (!location) return null;
  const upstreamOrigin = `http://${LOOPBACK_HOST}:${port}`;
  let resolved: URL;
  try {
    resolved = new URL(location, `${upstreamOrigin}${requestPath}`);
  } catch {
    return null;
  }
  if (resolved.origin !== upstreamOrigin) return null;
  const decision = evaluateOpenDesignRoute("GET", resolved.pathname);
  if (!decision.allowed) return null;
  return `${resolved.pathname}${resolved.search}`;
}

function classifyPreviewDocumentKind(
  contentType: string,
  pathname: string,
  forceActiveHtmlSandbox: boolean,
): "html" | "svg-or-xml" | "static" {
  const mediaType = contentType.split(";", 1)[0]?.trim().toLowerCase() ?? "";
  const lowerPath = pathname.toLowerCase();
  if (
    mediaType === "image/svg+xml" ||
    mediaType === "text/xml" ||
    mediaType === "application/xml" ||
    /\.(?:svg|xml)$/.test(lowerPath)
  ) {
    return "svg-or-xml";
  }
  if (
    forceActiveHtmlSandbox ||
    mediaType === "text/html" ||
    mediaType === "application/xhtml+xml" ||
    /\.(?:html|htm|xhtml)$/.test(lowerPath)
  ) {
    return "html";
  }
  return "static";
}

function previewContentSecurityPolicy(
  kind: "html" | "svg-or-xml" | "static",
  editorOrigin: string,
  desktopOrigin: string,
): string {
  const ancestors = `frame-ancestors 'self' ${desktopOrigin}`;
  if (kind === "svg-or-xml") {
    return `sandbox; default-src 'none'; img-src ${editorOrigin} data: blob:; style-src 'unsafe-inline'; ${ancestors}`;
  }
  if (kind === "html") {
    // Opaque sandbox origin without allow-same-origin plus connect-src 'none' prevents active
    // preview docs from accessing the editor DOM or reaching the daemon/host over the same origin.
    return [
      "sandbox allow-scripts",
      `default-src ${editorOrigin} data: blob:`,
      `script-src ${editorOrigin} 'unsafe-inline' 'unsafe-eval' blob:`,
      `style-src ${editorOrigin} 'unsafe-inline' data: blob:`,
      `img-src ${editorOrigin} data: blob:`,
      `font-src ${editorOrigin} data: blob:`,
      `media-src ${editorOrigin} data: blob:`,
      "connect-src 'none'",
      "form-action 'none'",
      "object-src 'none'",
      `base-uri ${editorOrigin}`,
      ancestors,
    ].join("; ");
  }
  return `default-src 'none'; ${ancestors}`;
}

function buildSafeResponseHeaders(
  upstream: NodeHttp.IncomingMessage,
  options: {
    readonly previewAsset: boolean;
    readonly forceActiveHtmlSandbox: boolean;
    readonly pathname: string;
    readonly editorOrigin: string;
    readonly desktopOrigin: string;
    readonly isSse: boolean;
    readonly emptyBody: boolean;
    readonly safeLocation: string | null;
  },
): Headers {
  const rawContentType = upstream.headers["content-type"];
  const contentType = Array.isArray(rawContentType)
    ? (rawContentType[0] ?? "")
    : (rawContentType ?? "");
  const headers = new Headers(
    options.previewAsset
      ? {
          "Cache-Control": "no-store",
          "Content-Security-Policy": previewContentSecurityPolicy(
            classifyPreviewDocumentKind(
              contentType,
              options.pathname,
              options.forceActiveHtmlSandbox,
            ),
            options.editorOrigin,
            options.desktopOrigin,
          ),
          "Referrer-Policy": "no-referrer",
          "X-Content-Type-Options": "nosniff",
        }
      : API_SECURITY_HEADERS,
  );

  for (const name of SAFE_RESPONSE_HEADERS) {
    if (options.emptyBody && name === "content-length") continue;
    if (options.isSse && name === "content-length") continue;
    const raw = upstream.headers[name];
    if (raw === undefined) continue;
    const value = Array.isArray(raw) ? raw.join(", ") : raw;
    if (name === "cache-control" && !options.previewAsset) continue;
    headers.set(name, value);
  }
  if (options.safeLocation !== null) {
    headers.set("location", options.safeLocation);
  }
  if (options.isSse) {
    headers.set("cache-control", "no-cache, no-transform");
    headers.set("x-accel-buffering", "no");
  }
  return headers;
}

function streamIncomingMessage(
  upstreamRes: NodeHttp.IncomingMessage,
  upstreamReq: NodeHttp.ClientRequest,
  onDone: () => void,
): ReadableStream<Uint8Array> {
  let finished = false;
  const done = () => {
    if (finished) return;
    finished = true;
    onDone();
  };
  return new ReadableStream<Uint8Array>({
    start(controller) {
      upstreamRes.on("data", (chunk: Buffer) => {
        try {
          controller.enqueue(new Uint8Array(chunk.buffer, chunk.byteOffset, chunk.byteLength));
          if (controller.desiredSize !== null && controller.desiredSize <= 0) {
            upstreamRes.pause();
          }
        } catch {
          upstreamRes.destroy();
          upstreamReq.destroy();
          done();
        }
      });
      upstreamRes.once("end", () => {
        done();
        try {
          controller.close();
        } catch {
          // Stream already closed or errored.
        }
      });
      upstreamRes.once("error", (error) => {
        done();
        try {
          controller.error(error);
        } catch {
          // Stream already closed.
        }
      });
      upstreamRes.once("aborted", () => {
        done();
        try {
          controller.close();
        } catch {
          // Stream already closed.
        }
      });
    },
    pull() {
      upstreamRes.resume();
    },
    cancel() {
      upstreamRes.destroy();
      upstreamReq.destroy();
      done();
    },
  });
}

export function createOpenDesignRuntime(
  dataRoot: string,
  options?: OpenDesignRuntimeOptions,
): OpenDesignRuntime {
  const gate = options?.gate ?? openDesignRequestGate;
  const startupTimeoutMs = options?.startupTimeoutMs ?? DEFAULT_STARTUP_TIMEOUT_MS;
  const headersTimeoutMs = options?.headersTimeoutMs ?? DEFAULT_HEADERS_TIMEOUT_MS;
  const maxBodyBytes = options?.maxBodyBytes ?? DEFAULT_MAX_BODY_BYTES;
  const spawn = options?.spawnProcess ?? spawnLocalWebProcess;

  let running: RunningDaemon | undefined;
  let starting: Promise<RunningDaemon> | undefined;
  let startAbort: AbortController | undefined;
  let lifecycle = Promise.resolve();
  const activeRequests = new Set<() => void>();

  function abortActiveRequests() {
    for (const abort of Array.from(activeRequests)) {
      abort();
    }
    activeRequests.clear();
  }

  async function stopRunningLocked(): Promise<void> {
    startAbort?.abort(new Error("OpenDesign runtime stopped."));
    startAbort = undefined;
    abortActiveRequests();
    const pending = starting;
    if (pending) {
      await pending.catch(() => undefined);
    }
    const current = running;
    running = undefined;
    if (current) {
      const stopped = await current.process.stop();
      if (!stopped) {
        throw new Error("Could not stop OpenDesign backend cleanly.");
      }
    }
  }

  function serializeLifecycle<T>(operation: () => Promise<T>): Promise<T> {
    const next = lifecycle.catch(() => undefined).then(operation);
    lifecycle = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  }

  async function launchDaemon(
    workspaceInput: string,
    nodeInput: string,
    signal: AbortSignal,
  ): Promise<RunningDaemon> {
    if (!NodePath.isAbsolute(workspaceInput) || !NodePath.isAbsolute(nodeInput)) {
      throw new Error("OpenDesign workspace and managed Node path must be absolute.");
    }
    const [rootReal, workspaceReal, nodeReal] = await Promise.all([
      ensurePrivateDirectory(dataRoot),
      NodeFSP.realpath(workspaceInput),
      NodeFSP.realpath(nodeInput),
    ]);
    if (isPathInside(workspaceReal, rootReal)) {
      throw new Error("OpenDesign data root must live outside the checkout workspace.");
    }
    const serverEntry = NodePath.join(workspaceReal, "apps", "daemon", "dist", "server.js");
    const serverEntryReal = await NodeFSP.realpath(serverEntry);
    if (
      !isPathInside(workspaceReal, serverEntryReal) ||
      !(await NodeFSP.stat(serverEntryReal)).isFile()
    ) {
      throw new Error("OpenDesign daemon entry is missing or outside the workspace.");
    }
    await NodeFSP.access(nodeReal, NodeFS.constants.X_OK);

    const dataDir = await ensurePrivateDirectory(NodePath.join(rootReal, "data"));
    const profileDir = await ensurePrivateDirectory(NodePath.join(rootReal, "profile"));
    const home = await ensurePrivateDirectory(NodePath.join(profileDir, "home"));
    const xdg = await ensurePrivateDirectory(NodePath.join(profileDir, "xdg"));
    const [xdgData, xdgConfig, xdgState, xdgCache, tmpDir] = await Promise.all([
      ensurePrivateDirectory(NodePath.join(xdg, "data")),
      ensurePrivateDirectory(NodePath.join(xdg, "config")),
      ensurePrivateDirectory(NodePath.join(xdg, "state")),
      ensurePrivateDirectory(NodePath.join(xdg, "cache")),
      ensurePrivateDirectory(NodePath.join(profileDir, "tmp")),
    ]);

    signal.throwIfAborted();

    const authToken = NodeCrypto.randomBytes(32).toString("base64url");
    const readyMarker = `__OPENDESIGN_RUNTIME_READY_${NodeCrypto.randomBytes(12).toString("hex")}__`;
    const launchDir = await NodeFSP.mkdtemp(NodePath.join(tmpDir, "launch-"));
    await NodeFSP.chmod(launchDir, 0o700);
    const authFile = NodePath.join(launchDir, "auth.json");

    let managed: ManagedLocalWebProcess | undefined;
    try {
      await NodeFSP.writeFile(
        authFile,
        JSON.stringify({ token: authToken, readyMarker, serverEntry: serverEntryReal }),
        { flag: "wx", mode: 0o600 },
      );

      const env = openDesignEnv({
        home,
        dataDir,
        xdgData,
        xdgConfig,
        xdgState,
        xdgCache,
        tmpDir,
        authFile,
      });

      managed = spawn(nodeReal, ["-e", DAEMON_BOOTSTRAP_SCRIPT], {
        cwd: dataDir,
        env,
        stderr: "pipe",
        graceMs: GRACEFUL_SHUTDOWN_MS,
        helperGraceMs: HELPER_GRACE_MS,
      });

      const readySignal = AbortSignal.any([signal, AbortSignal.timeout(startupTimeoutMs)]);
      const { port } = await waitForReadyPort(managed, readyMarker, readySignal);

      let isReady = false;
      while (!readySignal.aborted && !managed.hasExited()) {
        if (await probeReady(port, authToken, readySignal)) {
          isReady = true;
          break;
        }
        await new Promise<void>((resolve) => setTimeout(resolve, 100));
      }
      if (!isReady) {
        throw new Error("OpenDesign backend failed readiness verification.");
      }

      const instance: RunningDaemon = {
        workspace: workspaceReal,
        rawWorkspace: workspaceInput,
        node: nodeReal,
        rawNode: nodeInput,
        port,
        authToken,
        process: managed,
      };
      void managed.exited.then(() => {
        if (running === instance) running = undefined;
      });
      return instance;
    } catch (error) {
      if (managed) {
        await managed.stop().catch(() => {});
      }
      throw error;
    } finally {
      await NodeFSP.rm(launchDir, { recursive: true, force: true }).catch(() => {});
    }
  }

  async function ensureRunning(context: OpenDesignRuntimeContext): Promise<RunningDaemon> {
    if (
      running &&
      !running.process.hasExited() &&
      (running.workspace === context.workspace || running.rawWorkspace === context.workspace) &&
      (running.node === context.node || running.rawNode === context.node)
    ) {
      return running;
    }
    return serializeLifecycle(async () => {
      const workspaceReal = NodePath.isAbsolute(context.workspace)
        ? await NodeFSP.realpath(context.workspace)
        : context.workspace;
      const nodeReal = NodePath.isAbsolute(context.node)
        ? await NodeFSP.realpath(context.node)
        : context.node;
      if (
        running &&
        !running.process.hasExited() &&
        running.workspace === workspaceReal &&
        running.node === nodeReal
      ) {
        return running;
      }
      if (running) {
        await stopRunningLocked();
      }
      const controller = new AbortController();
      startAbort = controller;
      const job = launchDaemon(context.workspace, context.node, controller.signal);
      starting = job;
      try {
        const started = await job;
        if (controller.signal.aborted) {
          await started.process.stop().catch(() => {});
          throw new Error("OpenDesign runtime stopped.");
        }
        running = started;
        return started;
      } finally {
        if (starting === job) starting = undefined;
        if (startAbort === controller) startAbort = undefined;
      }
    });
  }

  function proxyToDaemon(
    daemon: RunningDaemon,
    request: Request,
    requestUrl: URL,
    body: Buffer | undefined,
    route: { readonly previewAsset: boolean; readonly forceActiveHtmlSandbox: boolean },
    origins: { readonly editorOrigin: string; readonly desktopOrigin: string },
  ): Promise<Response> {
    return new Promise<Response>((resolve) => {
      let settled = false;
      const finish = (response: Response) => {
        if (settled) return;
        settled = true;
        resolve(response);
      };

      const upstreamPath = `${requestUrl.pathname}${requestUrl.search}`;
      const headers = buildSafeUpstreamHeaders(
        request,
        daemon.port,
        daemon.authToken,
        body?.byteLength,
      );

      let upstreamRes: NodeHttp.IncomingMessage | undefined;
      let headerTimer: ReturnType<typeof setTimeout> | undefined;

      const cancel = () => {
        if (headerTimer) {
          clearTimeout(headerTimer);
          headerTimer = undefined;
        }
        upstreamRes?.destroy();
        upstreamReq.destroy();
      };

      const onClientAbort = () => {
        cancel();
        activeRequests.delete(cancel);
        finish(new Response(null, { status: 499, headers: API_SECURITY_HEADERS }));
      };

      const upstreamReq = NodeHttp.request(
        {
          hostname: LOOPBACK_HOST,
          port: daemon.port,
          method: request.method,
          path: upstreamPath,
          headers,
        },
        (res) => {
          upstreamRes = res;
          if (headerTimer) {
            clearTimeout(headerTimer);
            headerTimer = undefined;
          }

          const status = res.statusCode ?? 502;
          if (status >= 300 && status < 400 && status !== 304) {
            const rawLocation = res.headers.location;
            const locationValue = Array.isArray(rawLocation) ? rawLocation[0] : rawLocation;
            const safeLocation = sanitizeRedirectLocation(
              locationValue,
              daemon.port,
              requestUrl.pathname,
            );
            res.resume();
            activeRequests.delete(cancel);
            request.signal.removeEventListener("abort", onClientAbort);
            if (!safeLocation) {
              res.destroy();
              finish(jsonResponse(502, { error: "Blocked external redirect." }));
              return;
            }
            const outHeaders = buildSafeResponseHeaders(res, {
              previewAsset: route.previewAsset,
              forceActiveHtmlSandbox: route.forceActiveHtmlSandbox,
              pathname: requestUrl.pathname,
              editorOrigin: origins.editorOrigin,
              desktopOrigin: origins.desktopOrigin,
              isSse: false,
              emptyBody: true,
              safeLocation,
            });
            finish(new Response(null, { status, headers: outHeaders }));
            return;
          }

          const rawContentType = res.headers["content-type"];
          const contentType = (
            Array.isArray(rawContentType) ? rawContentType[0] : (rawContentType ?? "")
          ).toLowerCase();
          const isSse = contentType.startsWith("text/event-stream");
          const emptyBody = request.method === "HEAD" || EMPTY_BODY_STATUSES.has(status);
          const outHeaders = buildSafeResponseHeaders(res, {
            previewAsset: route.previewAsset,
            forceActiveHtmlSandbox: route.forceActiveHtmlSandbox,
            pathname: requestUrl.pathname,
            editorOrigin: origins.editorOrigin,
            desktopOrigin: origins.desktopOrigin,
            isSse,
            emptyBody,
            safeLocation: null,
          });

          if (emptyBody) {
            res.resume();
            activeRequests.delete(cancel);
            request.signal.removeEventListener("abort", onClientAbort);
            finish(new Response(null, { status, headers: outHeaders }));
            return;
          }

          const cleanupStream = () => {
            activeRequests.delete(cancel);
            request.signal.removeEventListener("abort", onClientAbort);
          };
          const stream = streamIncomingMessage(res, upstreamReq, cleanupStream);
          finish(new Response(stream, { status, headers: outHeaders }));
        },
      );

      headerTimer = setTimeout(() => {
        cancel();
        activeRequests.delete(cancel);
        request.signal.removeEventListener("abort", onClientAbort);
        finish(jsonResponse(504, { error: "OpenDesign backend timed out." }));
      }, headersTimeoutMs);

      upstreamReq.on("error", () => {
        if (headerTimer) {
          clearTimeout(headerTimer);
          headerTimer = undefined;
        }
        activeRequests.delete(cancel);
        request.signal.removeEventListener("abort", onClientAbort);
        if (request.signal.aborted) {
          finish(new Response(null, { status: 499, headers: API_SECURITY_HEADERS }));
          return;
        }
        finish(jsonResponse(502, { error: "OpenDesign backend is unavailable." }));
      });

      activeRequests.add(cancel);
      if (request.signal.aborted) {
        onClientAbort();
        return;
      }
      request.signal.addEventListener("abort", onClientAbort, { once: true });

      if (body && body.byteLength > 0) {
        upstreamReq.end(body);
      } else {
        upstreamReq.end();
      }
    });
  }

  return {
    async handle(request: Request, context: OpenDesignRuntimeContext): Promise<Response> {
      const origins = parseTrustedOrigins(context.origin);
      if (!origins) {
        return jsonResponse(403, { error: "Untrusted OpenDesign origin." });
      }

      const requestUrl = URL.parse(request.url);
      if (
        !requestUrl ||
        requestUrl.username ||
        requestUrl.password ||
        originOf(requestUrl) !== origins.editorOrigin
      ) {
        return jsonResponse(403, { error: "Cross-origin request rejected." });
      }

      const route = evaluateOpenDesignRoute(request.method, requestUrl.pathname);
      if (!route.allowed) {
        return jsonResponse(route.status, {
          error: {
            code: route.status === 403 ? "CAPABILITY_RESTRICTED" : "REQUEST_REJECTED",
            message: route.reason,
          },
        });
      }

      const scope = gate.authorize(request);
      if (!scope) {
        return jsonResponse(403, { error: "Untrusted OpenDesign request." });
      }
      const upperMethod = request.method.toUpperCase();
      if (scope === "preview" && (!route.previewAsset || !READ_METHODS.has(upperMethod))) {
        return jsonResponse(403, { error: "Preview frames may only read preview assets." });
      }

      if (
        !checkSameOriginHeaders(
          request,
          origins.editorOrigin,
          scope,
          route.previewAsset,
          upperMethod,
        )
      ) {
        return jsonResponse(403, { error: "Same-origin enforcement rejected request." });
      }

      const decoded = canonicalizeRequestPath(requestUrl.pathname)!;
      const routeKey = normalizeRouteKey(decoded);

      // Never expose the private loopback port to the renderer; force same-origin preview rendering.
      if (routeKey === "/api/preview/isolation" && READ_METHODS.has(upperMethod)) {
        const payload = JSON.stringify({
          supported: false,
          projectOrigins: false,
          baseOrigin: null,
          pathPrefix: "powered",
        });
        return new Response(upperMethod === "HEAD" ? null : payload, {
          status: 200,
          headers: {
            ...API_SECURITY_HEADERS,
            "Content-Type": "application/json; charset=utf-8",
          },
        });
      }

      let body: Buffer | undefined;
      if (!READ_METHODS.has(upperMethod)) {
        const readResult = await readBoundedBody(request, maxBodyBytes);
        if (!readResult.ok) {
          return jsonResponse(readResult.status, { error: "Request body too large." });
        }
        const bodyCheck = validateGuardedJsonBody(upperMethod, routeKey, readResult.body);
        if (!bodyCheck.ok) {
          return jsonResponse(bodyCheck.status, {
            error: { code: "CAPABILITY_RESTRICTED", message: bodyCheck.message },
          });
        }
        body = readResult.body;
      }

      let daemon: RunningDaemon;
      try {
        daemon = await ensureRunning(context);
      } catch {
        return jsonResponse(503, { error: "OpenDesign backend could not be started." });
      }

      return proxyToDaemon(daemon, request, requestUrl, body, route, origins);
    },

    stop(): Promise<void> {
      // Abort any in-flight startup or active SSE streams immediately before serializing teardown.
      startAbort?.abort(new Error("OpenDesign runtime stopped."));
      abortActiveRequests();
      return serializeLifecycle(() => stopRunningLocked());
    },
  };
}
