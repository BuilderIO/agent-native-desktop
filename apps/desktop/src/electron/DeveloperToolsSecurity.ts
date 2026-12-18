import type {
  StorybookCheckResult,
  StorybookStoryEntry,
  ValidatedLoopbackTarget,
} from "./DeveloperToolsContract.ts";

/** Hardened Electron WebPreferences for all isolated developer tool guest surfaces. */
export const UNPRIVILEGED_WEB_PREFERENCES = {
  sandbox: true,
  contextIsolation: true,
  nodeIntegration: false,
  nodeIntegrationInWorker: false,
  nodeIntegrationInSubFrames: false,
  webviewTag: false,
  webSecurity: true,
  allowRunningInsecureContent: false,
  navigateOnDragDrop: false,
  spellcheck: false,
} as const;

const CANONICAL_LOOPBACK_AUTHORITY =
  /^http:\/\/(127\.0\.0\.1|localhost|\[::1\]):(\d{1,5})(?:[/?#]|$)/i;
const MAX_VERIFY_RESPONSE_BYTES = 1024 * 1024;
const DEFAULT_VERIFY_TIMEOUT_MS = 2000;
const MAX_STORIES_RETURNED = 50;
const SAFE_STORY_ID = /^[A-Za-z0-9_-]{1,200}$/;

export function isValidStorybookStoryId(value: unknown): value is string {
  return typeof value === "string" && SAFE_STORY_ID.test(value);
}

function extractLoopbackPort(rawUrl: string): number | null {
  try {
    const parsed = new URL(rawUrl);
    if (
      parsed.protocol !== "http:" &&
      parsed.protocol !== "https:" &&
      parsed.protocol !== "ws:" &&
      parsed.protocol !== "wss:"
    ) {
      return null;
    }
    const host = parsed.hostname.toLowerCase();
    if (host !== "127.0.0.1" && host !== "localhost" && host !== "[::1]") {
      return null;
    }
    const portText =
      parsed.port || (parsed.protocol === "http:" || parsed.protocol === "ws:" ? "80" : "443");
    const port = Number(portText);
    return Number.isInteger(port) && port >= 1 && port <= 65_535 ? port : null;
  } catch {
    return null;
  }
}

export function collectBlockedLoopbackPorts(
  blockedOrigins?: readonly string[],
  extraPorts?: ReadonlySet<number>,
): ReadonlySet<number> {
  const ports = new Set<number>();
  if (extraPorts) {
    for (const port of extraPorts) {
      if (Number.isInteger(port) && port >= 1 && port <= 65_535) ports.add(port);
    }
  }
  if (blockedOrigins) {
    for (const entry of blockedOrigins) {
      const port = extractLoopbackPort(entry);
      if (port !== null) ports.add(port);
    }
  }
  return ports;
}

export interface ValidateLoopbackOptions {
  readonly blockedOrigins?: readonly string[] | undefined;
  readonly blockedPorts?: ReadonlySet<number> | undefined;
}

/**
 * Accepts only explicit canonical loopback HTTP URLs (`http://127.0.0.1:<port>`,
 * `http://localhost:<port>`, `http://[::1]:<port>`) without credentials and
 * never targeting a blocked host-shell port.
 */
export function validateLoopbackTargetUrl(
  rawUrl: string,
  options?: ValidateLoopbackOptions,
): ValidatedLoopbackTarget {
  const trimmed = rawUrl.trim();
  if (!trimmed || trimmed.length > 2048 || /[\u0000-\u001f\u007f\s]/.test(trimmed)) {
    throw new Error("Enter a valid local URL such as http://localhost:3000.");
  }
  // Reject obfuscated IP literals (octal, hex, decimal, IPv4-mapped IPv6) before URL normalization.
  const authorityMatch = CANONICAL_LOOPBACK_AUTHORITY.exec(trimmed);
  if (!authorityMatch) {
    throw new Error(
      "Only explicit local http://localhost:<port>, http://127.0.0.1:<port>, or http://[::1]:<port> URLs are allowed.",
    );
  }
  const parsed = URL.parse(trimmed);
  if (!parsed || parsed.protocol !== "http:" || parsed.username || parsed.password) {
    throw new Error("Local URLs must use http:// on loopback without embedded credentials.");
  }
  const host = parsed.hostname.toLowerCase();
  if (host !== "127.0.0.1" && host !== "localhost" && host !== "[::1]") {
    throw new Error("Only loopback hosts (localhost, 127.0.0.1, [::1]) are allowed.");
  }
  const port = Number(authorityMatch[2]);
  if (!Number.isInteger(port) || port < 1 || port > 65_535 || port === 80) {
    throw new Error("Specify an explicit local port between 1 and 65535 (excluding port 80).");
  }
  const blockedPorts = collectBlockedLoopbackPorts(options?.blockedOrigins, options?.blockedPorts);
  if (blockedPorts.has(port)) {
    throw new Error("Cannot connect to Agent-Native host shell or reserved internal ports.");
  }
  return {
    url: parsed.toString(),
    origin: parsed.origin,
    host,
    port,
  };
}

export interface NavigationPolicy {
  readonly canNavigate: (url: string) => boolean;
  readonly canRequest: (url: URL, method: string, resourceType?: string) => boolean;
}

/**
 * Locks a target local dev or Storybook WebContents strictly to the user-selected
 * loopback origin (plus same-origin WebSocket for HMR and data/same-origin blob URLs).
 */
export function createTargetNavigationPolicy(
  target: ValidatedLoopbackTarget,
  options?: { readonly blockedPorts?: ReadonlySet<number> | undefined },
): NavigationPolicy {
  const wsOrigin = target.origin.replace(/^http:/, "ws:");
  const blockedPorts = options?.blockedPorts;

  function canNavigate(url: string): boolean {
    try {
      const validated = validateLoopbackTargetUrl(url, { blockedPorts });
      return validated.origin === target.origin;
    } catch {
      return false;
    }
  }

  function canRequest(url: URL, _method: string, resourceType?: string): boolean {
    if (resourceType === "mainFrame") {
      return canNavigate(url.toString());
    }
    if (url.protocol === "data:") return true;
    if (url.protocol === "blob:") return url.origin === target.origin;
    if (url.username || url.password) return false;
    if (url.protocol === "http:") {
      return url.origin === target.origin && !blockedPorts?.has(target.port);
    }
    if (url.protocol === "ws:") {
      return url.origin === wsOrigin && !blockedPorts?.has(target.port);
    }
    return false;
  }

  return { canNavigate, canRequest };
}

/**
 * Locks a Chromium DevTools frontend WebContents strictly to Electron's bundled
 * `devtools://devtools/` frontend. Never allows HTTP, file, or external URLs.
 */
export function createDevToolsUiNavigationPolicy(): NavigationPolicy {
  function canNavigate(url: string): boolean {
    if (url === "about:blank") return true;
    const parsed = URL.parse(url);
    return (
      parsed !== null &&
      parsed.protocol === "devtools:" &&
      parsed.hostname === "devtools" &&
      !parsed.username &&
      !parsed.password
    );
  }

  function canRequest(url: URL, _method: string, resourceType?: string): boolean {
    if (resourceType === "mainFrame") {
      return canNavigate(url.toString());
    }
    if (url.href === "about:blank" || url.protocol === "data:") return true;
    if (url.protocol === "blob:") {
      return url.origin === "devtools://devtools" || url.origin === "null";
    }
    return (
      url.protocol === "devtools:" && url.hostname === "devtools" && !url.username && !url.password
    );
  }

  return { canNavigate, canRequest };
}

async function readBoundedResponseText(response: Response, limit: number): Promise<string | null> {
  const reader = response.body?.getReader();
  if (!reader) {
    const text = await response.text();
    return Buffer.byteLength(text, "utf8") <= limit ? text : null;
  }
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      total += value.byteLength;
      if (total > limit) {
        await reader.cancel().catch(() => {});
        return null;
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  return Buffer.concat(chunks).toString("utf8");
}

function parseStorybookEntries(
  raw: unknown,
  protocol: "v5" | "v3",
): { readonly count: number; readonly stories: readonly StorybookStoryEntry[] } | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const record = raw as Record<string, unknown>;
  const map = protocol === "v5" ? record.entries : record.stories;
  if (!map || typeof map !== "object" || Array.isArray(map)) return null;
  let count = 0;
  const stories: StorybookStoryEntry[] = [];
  for (const item of Object.values(map as Record<string, unknown>)) {
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    const entry = item as Record<string, unknown>;
    if (typeof entry.id === "string" && typeof entry.title === "string") {
      count += 1;
      if (
        stories.length < MAX_STORIES_RETURNED &&
        isValidStorybookStoryId(entry.id) &&
        entry.type !== "docs"
      ) {
        stories.push({
          id: entry.id,
          title: entry.title.slice(0, 120),
          name: (typeof entry.name === "string" ? entry.name : entry.id).slice(0, 120),
        });
      }
    }
  }
  return { count, stories };
}

export interface VerifyStorybookOptions extends ValidateLoopbackOptions {
  readonly fetchImpl?: typeof fetch | undefined;
  readonly timeoutMs?: number | undefined;
}

/**
 * Verifies only the exact user-entered loopback URL on explicit Connect click.
 * Never scans ports, follows redirects, or runs package scripts.
 */
export async function verifyUserStorybookUrl(
  rawUrl: string,
  options?: VerifyStorybookOptions,
): Promise<StorybookCheckResult> {
  const target = validateLoopbackTargetUrl(rawUrl, options);
  const fetchImpl = options?.fetchImpl ?? fetch;
  const timeoutMs = options?.timeoutMs ?? DEFAULT_VERIFY_TIMEOUT_MS;

  async function fetchOnce(pathname: string): Promise<{
    readonly status: number;
    readonly redirected: boolean;
    readonly body: string | null;
  } | null> {
    const signal = AbortSignal.timeout(timeoutMs);
    try {
      const response = await fetchImpl(`${target.origin}${pathname}`, {
        method: "GET",
        redirect: "manual",
        credentials: "omit",
        signal,
        headers: { accept: "application/json, text/html;q=0.9" },
      });
      if (response.status >= 300 && response.status < 400) {
        return { status: response.status, redirected: true, body: null };
      }
      const body =
        response.status === 200
          ? await readBoundedResponseText(response, MAX_VERIFY_RESPONSE_BYTES)
          : null;
      return { status: response.status, redirected: false, body };
    } catch {
      return null;
    }
  }

  for (const [pathname, protocol] of [
    ["/index.json", "v5"],
    ["/stories.json", "v3"],
  ] as const) {
    const res = await fetchOnce(pathname);
    if (!res) {
      return {
        url: target.url,
        origin: target.origin,
        ok: false,
        protocol: null,
        storyCount: 0,
        error: `Could not reach a running Storybook server at ${target.origin}. Start Storybook in your project first.`,
      };
    }
    if (res.redirected) {
      return {
        url: target.url,
        origin: target.origin,
        ok: false,
        protocol: null,
        storyCount: 0,
        error: "Redirects are not allowed when connecting to a local Storybook server.",
      };
    }
    if (res.status === 200 && res.body !== null) {
      try {
        const parsed = parseStorybookEntries(JSON.parse(res.body), protocol);
        if (parsed !== null) {
          return {
            url: target.url,
            origin: target.origin,
            ok: true,
            protocol,
            storyCount: parsed.count,
            ...(parsed.stories.length > 0 ? { stories: parsed.stories } : {}),
          };
        }
      } catch {
        // Non-JSON response on this endpoint; check next Storybook marker.
      }
    }
  }

  const iframeRes = await fetchOnce("/iframe.html");
  if (!iframeRes) {
    return {
      url: target.url,
      origin: target.origin,
      ok: false,
      protocol: null,
      storyCount: 0,
      error: `Could not reach a running Storybook server at ${target.origin}. Start Storybook in your project first.`,
    };
  }
  if (iframeRes.redirected) {
    return {
      url: target.url,
      origin: target.origin,
      ok: false,
      protocol: null,
      storyCount: 0,
      error: "Redirects are not allowed when connecting to a local Storybook server.",
    };
  }
  if (
    iframeRes.status === 200 &&
    iframeRes.body !== null &&
    /(?:storybook-root|sb-show-main|__STORYBOOK_)/i.test(iframeRes.body)
  ) {
    return {
      url: target.url,
      origin: target.origin,
      ok: true,
      protocol: "iframe",
      storyCount: 0,
    };
  }

  return {
    url: target.url,
    origin: target.origin,
    ok: false,
    protocol: null,
    storyCount: 0,
    error: `The server at ${target.origin} did not respond like a Storybook instance (expected /index.json, /stories.json, or Storybook /iframe.html).`,
  };
}
