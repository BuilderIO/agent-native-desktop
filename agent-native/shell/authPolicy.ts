import {
  BUILDER_LABS_MOUNT_PATHS,
  desktopWorkspaces,
  isConnectedWorkspaceOrigin,
  LABS_ORIGIN,
} from "./appProfile.ts";

export const CRM_ORIGIN = "https://beta.crm-2.agent-native.com";
const isAuthOrigin = (origin: string) =>
  origin === CRM_ORIGIN || origin === LABS_ORIGIN || isConnectedWorkspaceOrigin(origin);

/** Limits a popup that opened without a connect URL: it starts blank or on the app's own waiting page and may only
 * proceed to the app's connect page or a Builder.io connect host. Once it reaches a Builder host, the sign-in
 * chain that follows (SSO providers, the return to the app) runs under the ordinary popup rules. */
export type PopupGate = {
  readonly origin: string;
  readonly basePath: string;
  reachedBuilder: boolean;
};
type Scope = {
  readonly parentId: number;
  readonly parentIsValid: () => boolean;
  readonly onBlockedNavigation?: (host: string) => void;
  readonly externalConsent?: (opened: boolean, authorizeUrl?: string) => void;
  readonly gate?: PopupGate | undefined;
};
const sessions = new WeakMap<object, string>();
const popups = new WeakMap<object, Map<number, Scope>>();
const navigationReporters = new WeakMap<object, Map<number, (host: string) => void>>();

export function registerAppNavigationReporter(
  session: object,
  id: number,
  report: (host: string) => void,
): () => void {
  if (!isAuthAppSession(session)) throw new Error("Unknown app session for navigation feedback");
  let reporters = navigationReporters.get(session);
  if (!reporters) navigationReporters.set(session, (reporters = new Map()));
  reporters.set(id, report);
  return () => {
    if (reporters.get(id) === report) reporters.delete(id);
  };
}

export function notifyBlockedNavigation(
  session: object,
  id: number | undefined,
  host: string,
): void {
  if (id === undefined || !isAuthAppSession(session)) return;
  const popup = popups.get(session)?.get(id);
  if (popup?.parentIsValid()) popup.onBlockedNavigation?.(host);
  else navigationReporters.get(session)?.get(id)?.(host);
}

export function registerAppSession(session: object, origin: string): void {
  const registered = sessions.get(session);
  if (registered !== undefined && registered !== origin) {
    throw new Error("Cannot register an app session for a different origin");
  }
  sessions.set(session, origin);
}
/** Includes validated local apps without granting them hosted sign-in privileges. */
export function isRegisteredAppSession(session: object): boolean {
  return sessions.has(session);
}
export function appAuthOrigin(session: object): string | undefined {
  const origin = sessions.get(session);
  return origin !== undefined && isAuthOrigin(origin) ? origin : undefined;
}
export function isAuthAppSession(session: object): boolean {
  return appAuthOrigin(session) !== undefined;
}
export function isInitialPopupUrl(url: string, origin = CRM_ORIGIN, parentUrl?: string): boolean {
  if (!isAuthOrigin(origin)) return false;
  if (url === `${origin}/_agent-native/oauth/popup`) return true;
  if (!parentUrl) return false;
  const basePath = appBasePath(parentUrl, origin);
  if (basePath === undefined) return false;
  const target = URL.parse(url);
  if (!target || target.origin !== origin || target.username || target.password || target.hash)
    return false;
  if (!target.pathname.startsWith(basePath + "/")) return false;
  const path = target.pathname.slice(basePath.length);
  return /^\/_agent-native\/connections\/oauth\/[a-z0-9_-]+\/start$/.test(path);
}
const POPUP_WAITING_PATH = "/_agent-native/oauth/popup";
const BUILDER_CONNECT_PATH = "/_agent-native/builder/connect";
const BUILDER_CONNECT_HOSTS = [
  "builder.io",
  "builder.my",
  "builderio.xyz",
  "builderio.dev",
  "builder.codes",
];

/** The mounted base path of the workspace app showing `pageUrl`, such as `/analytics-2`. Only a catalog app on the
 * given origin has one, so an unmounted origin like the CRM beta never does. */
function appBasePath(pageUrl: string, origin: string): string | undefined {
  try {
    const page = new URL(pageUrl);
    if (page.origin !== origin || page.username || page.password) return undefined;
    const catalogPaths = desktopWorkspaces()
      .flatMap((workspace) => workspace.apps)
      .filter((app) => app.origin === origin && app.startPath !== "/")
      .map((app) => app.startPath);
    const mountedPaths =
      origin === LABS_ORIGIN ? [...catalogPaths, ...BUILDER_LABS_MOUNT_PATHS] : catalogPaths;
    return mountedPaths.find(
      (base) => page.pathname === base || page.pathname.startsWith(`${base}/`),
    );
  } catch {
    return undefined;
  }
}
function isAppPath(url: string, origin: string, path: string, query: boolean): boolean {
  try {
    const parsed = new URL(url);
    return (
      parsed.origin === origin &&
      parsed.pathname === path &&
      !parsed.username &&
      !parsed.password &&
      !parsed.hash &&
      (query || !parsed.search)
    );
  } catch {
    return false;
  }
}
function isBuilderConnectHost(url: string): boolean {
  try {
    const parsed = new URL(url);
    return (
      parsed.protocol === "https:" &&
      !parsed.port &&
      !parsed.username &&
      !parsed.password &&
      BUILDER_CONNECT_HOSTS.some(
        (host) => parsed.hostname === host || parsed.hostname.endsWith(`.${host}`),
      )
    );
  } catch {
    return false;
  }
}
/** A window.open target a mounted Labs app may use for the Builder.io connect popup: a blank window the app then
 * navigates, or its own waiting page (the query carries tracking). Anything else, and any parent that isn't a
 * workspace app on this origin, gets no gate and so no popup. */
export function appPopupGate(
  url: string,
  origin: string,
  parentUrl: string,
): PopupGate | undefined {
  if (!isAuthOrigin(origin)) return undefined;
  const basePath = appBasePath(parentUrl, origin);
  if (basePath === undefined) return undefined;
  if (url !== "about:blank" && !isAppPath(url, origin, `${basePath}${POPUP_WAITING_PATH}`, true))
    return undefined;
  return { origin, basePath, reachedBuilder: false };
}
export type PopupNavigation = "default" | "blank" | "block";
/** Asks a gated popup whether a navigation may proceed. "default" leaves it to the ordinary popup rules, "blank"
 * lets the initial blank document load, "block" refuses it. Reaching a Builder host lifts the gate. */
export function gatePopupNavigation(
  session: object,
  id: number | undefined,
  url: string,
  mainFrame: boolean,
): PopupNavigation {
  const scope = id === undefined ? undefined : popups.get(session)?.get(id);
  const gate = scope?.gate;
  if (!scope || !gate || gate.reachedBuilder) return "default";
  if (!scope.parentIsValid() || !mainFrame) return "block";
  if (url === "about:blank") return "blank";
  if (
    isAppPath(url, gate.origin, `${gate.basePath}${POPUP_WAITING_PATH}`, true) ||
    isAppPath(url, gate.origin, `${gate.basePath}${BUILDER_CONNECT_PATH}`, true)
  )
    return "default";
  if (isBuilderConnectHost(url)) {
    gate.reachedBuilder = true;
    return "default";
  }
  return "block";
}
export function registerAuthPopup(session: object, id: number, scope: Scope): boolean {
  if (!isAuthAppSession(session) || id === scope.parentId || !scope.parentIsValid()) return false;
  let entries = popups.get(session);
  if (!entries) popups.set(session, (entries = new Map()));
  if (entries.has(id) || [...entries.values()].some((entry) => entry.parentId === scope.parentId))
    return false;
  entries.set(id, scope);
  return true;
}
export function notifyPopupExternalConsent(
  session: object,
  id: number,
  opened: boolean,
  authorizeUrl?: string,
): void {
  const scope = popups.get(session)?.get(id);
  if (scope && (!opened || scope.parentIsValid())) scope.externalConsent?.(opened, authorizeUrl);
}
export function authPopupParentId(session: object, id: number): number | undefined {
  const scope = popups.get(session)?.get(id);
  return scope?.parentIsValid() ? scope.parentId : undefined;
}
export function unregisterAuthPopup(session: object, id: number): void {
  popups.get(session)?.delete(id);
}
// Google's sign-in chain: session relays (accounts.youtube.com, accounts.google.<country>), follow-up prompts
// (gds.google.com) and, on a computer that isn't signed in yet, identity checks and challenge frames on myaccount,
// www and ogs.google.com. A missing host only breaks sign-in on a fresh machine. Product hosts like mail stay out.
const GOOGLE_SIGN_IN_HOSTS = new Set([
  "accounts.google.com",
  "accounts.youtube.com",
  "gds.google.com",
  "myaccount.google.com",
  "www.google.com",
  "ogs.google.com",
]);
function isGoogleSignInHost(host: string): boolean {
  return (
    GOOGLE_SIGN_IN_HOSTS.has(host) ||
    /^accounts\.google\.(?:[a-z]{2}|co\.[a-z]{2}|com\.[a-z]{2})$/.test(host)
  );
}
export function allowGoogleNavigation(
  session: object,
  id: number | undefined,
  url: string,
  mainFrame: boolean,
): boolean {
  if (id === undefined || !isAuthAppSession(session)) return false;
  const scope = popups.get(session)?.get(id);
  // Apps connect providers such as Gmail with a same-window redirect, not a popup.
  const allowed = scope
    ? scope.parentIsValid()
    : mainFrame && navigationReporters.get(session)?.has(id) === true;
  if (!allowed) return false;
  try {
    const parsed = new URL(url);
    return (
      parsed.protocol === "https:" &&
      isGoogleSignInHost(parsed.host) &&
      !parsed.username &&
      !parsed.password
    );
  } catch {
    return false;
  }
}

/** Steve 11/3: app sessions browse like a standard browser. Any http(s) page may load; only non-web schemes and
 * URLs carrying credentials are refused. */
export function isWebNavigation(url: string): boolean {
  try {
    const parsed = new URL(url);
    return (
      (parsed.protocol === "https:" || parsed.protocol === "http:") &&
      !parsed.username &&
      !parsed.password
    );
  } catch {
    return false;
  }
}
