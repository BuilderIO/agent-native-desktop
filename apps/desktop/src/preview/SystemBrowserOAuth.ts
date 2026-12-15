import { webContents } from "electron";

export const OAUTH_HANDOFF_HEADER = "X-Agent-Native-OAuth-Handoff";
const CONNECTION_OAUTH_PATH = "/_agent-native/connections/oauth/";
const GOOGLE_SIGN_IN_PATH = "/_agent-native/google/auth-url";
export const OAUTH_START_URL_FILTERS = [CONNECTION_OAUTH_PATH, GOOGLE_SIGN_IN_PATH].map(
  (path) => `/*${path.slice(1)}*`,
);
const PENDING_TTL_MS = 30 * 60_000;
const GOOGLE_AUTHORIZE_PATHS = new Set(["/o/oauth2/auth", "/o/oauth2/v2/auth"]);

interface PendingConsent {
  readonly webContentsId: number;
  readonly redirectUri: string;
  readonly expiresAt: number;
}

interface SystemBrowserOAuthConfig {
  readonly scheme: string;
  readonly openExternal: (url: string) => Promise<unknown>;
  readonly now?: () => number;
}

let config: SystemBrowserOAuthConfig | undefined;
const pending = new Map<string, PendingConsent>();

export function configureSystemBrowserOAuth(next: SystemBrowserOAuthConfig | undefined): void {
  config = next;
  pending.clear();
}

/** The scheme the app server signs into a desktop-started flow's state, or none before configure. */
export const systemBrowserOAuthScheme = (): string | undefined => config?.scheme;

export function isOAuthStartRequest(url: string, appOrigin: string): boolean {
  const parsed = URL.parse(url);
  return (
    parsed !== null &&
    parsed.origin === appOrigin &&
    (parsed.pathname.endsWith(GOOGLE_SIGN_IN_PATH) ||
      (parsed.pathname.includes(CONNECTION_OAUTH_PATH) && parsed.pathname.endsWith("/start")))
  );
}

function stateHandoffScheme(state: string): unknown {
  const payload = state.slice(0, state.lastIndexOf("."));
  try {
    return (JSON.parse(Buffer.from(payload, "base64url").toString()) as { hs?: unknown }).hs;
  } catch {
    // coercion-ok: an unreadable state is not a desktop handoff, so consent stays in the app.
    return undefined;
  }
}

/** Opens a Google consent the app server marked for this desktop in the system browser. */
export function divertGoogleConsent(url: string, webContentsId: number): boolean {
  if (!config) return false;
  const parsed = URL.parse(url);
  if (
    parsed?.protocol !== "https:" ||
    parsed.host !== "accounts.google.com" ||
    !GOOGLE_AUTHORIZE_PATHS.has(parsed.pathname)
  )
    return false;
  const state = parsed.searchParams.get("state");
  const redirectUri = URL.parse(parsed.searchParams.get("redirect_uri") ?? "");
  if (
    !state ||
    stateHandoffScheme(state) !== config.scheme ||
    redirectUri === null ||
    (redirectUri.protocol !== "https:" &&
      !(redirectUri.protocol === "http:" && redirectUri.hostname === "127.0.0.1"))
  )
    return false;
  const now = config.now?.() ?? performance.now();
  const callback = `${redirectUri.origin}${redirectUri.pathname}`;
  // A pane runs one consent per callback at a time: a retry replaces the attempt it abandoned, so
  // that attempt's late return cannot navigate or focus the pane over the new one.
  for (const [key, entry] of pending) {
    if (
      entry.expiresAt <= now ||
      (entry.webContentsId === webContentsId && entry.redirectUri === callback)
    )
      pending.delete(key);
  }
  pending.set(state, { webContentsId, redirectUri: callback, expiresAt: now + PENDING_TTL_MS });
  void config.openExternal(parsed.href).catch(() => pending.delete(state));
  return true;
}

/** Finishes a system-browser consent in the app view that started it, where the flow cookie lives. */
export function completeSystemBrowserOAuth(link: string): boolean {
  if (!config) return false;
  const parsed = URL.parse(link);
  if (
    parsed?.protocol !== `${config.scheme}:` ||
    parsed.host !== "app" ||
    parsed.pathname !== "/oauth-callback"
  )
    return false;
  const state = parsed.searchParams.get("state") ?? "";
  const entry = pending.get(state);
  pending.delete(state);
  if (!entry || entry.expiresAt <= (config.now?.() ?? performance.now())) return true;
  const view = webContents.fromId(entry.webContentsId);
  if (!view || view.isDestroyed()) return true;
  const callback = new URL(entry.redirectUri);
  callback.search = parsed.search;
  void view.loadURL(callback.href).catch(() => undefined);
  view.focus();
  return true;
}
