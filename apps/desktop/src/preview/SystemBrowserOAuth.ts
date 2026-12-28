import { authPopupParentId, notifyPopupExternalConsent } from "@agent-native/shell/authPolicy";
import { LABS_ORIGIN, isConnectedWorkspaceOrigin } from "@agent-native/shell/appProfile";
import { webContents } from "electron";

export const OAUTH_HANDOFF_HEADER = "X-Agent-Native-OAuth-Handoff";
const GOOGLE_CONNECTION_START =
  /^(?:\/[^/]+)?\/_agent-native\/connections\/oauth\/(?:google_[a-z0-9_]+|gmail|bigquery)\/start$/;
const GOOGLE_SIGN_IN_PATH = "/_agent-native/google/auth-url";
const PENDING_TTL_MS = 10 * 60_000;
const GOOGLE_AUTHORIZE_PATHS = new Set(["/o/oauth2/auth", "/o/oauth2/v2/auth"]);

interface PendingConsent {
  readonly parentId: number | undefined;
  readonly webContentsId: number;
  readonly authorizeUrl: string;
  readonly redirectUri: string;
  readonly sourceApp: string;
  readonly expiresAt: number;
}

interface SystemBrowserOAuthConfig {
  readonly scheme: string;
  readonly openExternal: (url: string) => Promise<boolean>;
  readonly now?: () => number;
}

let config: SystemBrowserOAuthConfig | undefined;
const pending = new Map<string, PendingConsent>();

// A workspace hosts several apps on one origin. The callback can use a separate relay,
// so compare the pane to its original location, independently of the callback URL.
function sourceApp(view: Electron.WebContents | undefined): string | undefined {
  if (!view || view.isDestroyed()) return undefined;
  let location = view.getURL();
  // A provider can redirect before its popup commits a document.
  const parentId = authPopupParentId(view.session, view.id);
  if (parentId !== undefined || !location || location === "about:blank") {
    const parent = parentId === undefined ? undefined : webContents.fromId(parentId);
    if (!parent || parent.isDestroyed() || parent.session !== view.session) return undefined;
    location = parent.getURL();
  }
  const pane = URL.parse(location);
  if (!pane || pane.origin === "null") return undefined;
  if (pane.origin !== LABS_ORIGIN && !isConnectedWorkspaceOrigin(pane.origin)) return pane.origin;
  return `${pane.origin}/${pane.pathname.split("/")[1] ?? ""}`;
}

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
    !parsed.username &&
    !parsed.password &&
    parsed.origin === appOrigin &&
    (/^\/(?:[^/]+\/)?_agent-native\/google\/auth-url$/.test(parsed.pathname) ||
      GOOGLE_CONNECTION_START.test(parsed.pathname))
  );
}

const googleStarts = new WeakMap<Electron.WebContents, Array<{ app: string; expiresAt: number }>>();

export function recordGoogleStart(id: number, url: string): boolean {
  const view = webContents.fromId(id);
  const app = sourceApp(view);
  if (!app || !view) return false;
  const mount = app.replace(/\/$/, "");
  const start = new URL(url);
  if (
    !isOAuthStartRequest(url, new URL(app).origin) ||
    !(start.href.startsWith(mount + "/_agent-native/") || start.pathname === GOOGLE_SIGN_IN_PATH)
  )
    return false;
  const now = config?.now?.() ?? performance.now();
  const starts =
    googleStarts.get(view)?.filter((entry) => entry.app === app && entry.expiresAt > now) ?? [];
  starts.push({ app, expiresAt: now + PENDING_TTL_MS });
  googleStarts.set(view, starts);
  return true;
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

/** A renderer navigation can be vetoed before Chromium replaces its current document. */
export function installPaneConsentHandoff(
  view: Electron.WebContents,
  appOrigin: string,
  onOpenFailed: () => void,
): void {
  const intercept = (event: Electron.Event, url: string) => {
    if (
      URL.parse(view.getURL())?.origin === appOrigin &&
      divertGoogleConsent(url, view.id, onOpenFailed, true)
    )
      event.preventDefault();
  };
  view.on("will-navigate", intercept);
  view.on("will-redirect", (event, url, _inPlace, mainFrame) => {
    if (mainFrame) intercept(event, url);
  });
}

/** Opens a Google consent the app server marked for this desktop in the system browser. */
export function divertGoogleConsent(
  url: string,
  webContentsId: number,
  onOpenFailed?: () => void,
  paneNavigation = false,
): boolean {
  if (!config) return false;
  const parsed = URL.parse(url);
  if (
    parsed?.protocol !== "https:" ||
    parsed.username ||
    parsed.password ||
    parsed.searchParams.getAll("redirect_uri").length !== 1 ||
    parsed.searchParams.getAll("state").length !== 1 ||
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
    redirectUri.protocol !== "https:" ||
    redirectUri.username !== "" ||
    redirectUri.password !== ""
  )
    return false;
  const view = webContents.fromId(webContentsId);
  const app = sourceApp(view);
  if (!view || !app) return false;
  const now = config.now?.() ?? performance.now();
  const parentId = authPopupParentId(view.session, view.id);
  const root = new URL(app).origin;
  const callback = redirectUri.href;
  const suffix = "/_agent-native/google/callback";
  const workspaceRelay = isConnectedWorkspaceOrigin(root) && callback === LABS_ORIGIN + suffix;
  const existing = pending.get(state);
  const replacingPopup =
    existing && existing.webContentsId !== webContentsId && existing.expiresAt > now;
  if (replacingPopup) {
    const priorView = webContents.fromId(existing.webContentsId);
    if (
      parentId === undefined ||
      parentId !== existing.parentId ||
      existing.sourceApp !== app ||
      existing.authorizeUrl !== parsed.href ||
      (priorView && !priorView.isDestroyed())
    )
      return false;
  }
  const retry =
    existing &&
    existing.expiresAt > now &&
    existing.sourceApp === app &&
    existing.authorizeUrl === parsed.href
      ? existing
      : undefined;
  if (retry && !paneNavigation && !replacingPopup) return true;
  const owner = googleStarts.has(view)
    ? view
    : parentId !== undefined
      ? webContents.fromId(parentId)
      : undefined;
  const starts = owner && googleStarts.get(owner);
  const recordedStart = starts?.find((entry) => entry.app === app && entry.expiresAt > now);
  const start = recordedStart ?? (retry && { app, expiresAt: retry.expiresAt });
  if (
    !start ||
    start.app !== app ||
    start.expiresAt <= now ||
    (!workspaceRelay && callback !== root + suffix && callback !== app.replace(/\/$/, "") + suffix)
  )
    return false;
  if (owner && starts) {
    const remaining = starts.filter((entry) => entry !== start && entry.expiresAt > now);
    if (remaining.length) googleStarts.set(owner, remaining);
    else googleStarts.delete(owner);
  }
  // A pane runs one consent per callback at a time: a retry replaces the attempt it abandoned, so
  // that attempt's late return cannot navigate or focus the pane over the new one.
  for (const [key, entry] of pending) {
    if (
      entry.expiresAt <= now ||
      (entry.webContentsId === webContentsId && entry.redirectUri === callback)
    )
      pending.delete(key);
  }
  const attempt = {
    parentId,
    webContentsId,
    authorizeUrl: parsed.href,
    redirectUri: callback,
    sourceApp: app,
    expiresAt: retry?.expiresAt ?? now + PENDING_TTL_MS,
  };
  pending.set(state, attempt);
  notifyPopupExternalConsent(view.session, webContentsId, true, parsed.href);
  const failed = () => {
    if (pending.get(state) !== attempt) return;
    pending.delete(state);
    if (
      owner &&
      !googleStarts.has(owner) &&
      start.expiresAt > (config?.now?.() ?? performance.now()) &&
      sourceApp(owner) === app
    )
      googleStarts.set(owner, [start]);
    const reportFailure = sourceApp(webContents.fromId(webContentsId)) === attempt.sourceApp;
    notifyPopupExternalConsent(view.session, webContentsId, false);
    if (reportFailure) {
      onOpenFailed?.();
    }
  };
  void config.openExternal(parsed.href).then((opened) => {
    if (!opened) failed();
  }, failed);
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
  if (
    parsed.username ||
    parsed.password ||
    parsed.searchParams.getAll("state").length !== 1 ||
    parsed.searchParams.getAll("redirect_uri").length > 1
  )
    return true;
  const state = parsed.searchParams.get("state") ?? "";
  const entry = pending.get(state);
  if (
    parsed.searchParams.has("redirect_uri") &&
    parsed.searchParams.get("redirect_uri") !== entry?.redirectUri
  )
    return true;
  pending.delete(state);
  if (!entry || entry.expiresAt <= (config.now?.() ?? performance.now())) return true;
  const view = webContents.fromId(entry.webContentsId);
  if (!view || sourceApp(view) !== entry.sourceApp) return true;
  googleStarts.delete(view);
  const callback = new URL(entry.redirectUri);
  callback.search = parsed.search;
  void view.loadURL(callback.href).catch(() => undefined);
  const parentId = authPopupParentId(view.session, view.id);
  (parentId === undefined ? view : webContents.fromId(parentId))?.focus();
  return true;
}
