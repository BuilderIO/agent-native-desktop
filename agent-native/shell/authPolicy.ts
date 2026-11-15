import { DESKTOP_WORKSPACES } from "./appProfile.ts";

export const CRM_ORIGIN = "https://beta.crm-2.agent-native.com";
const authOrigins = new Set([
  CRM_ORIGIN,
  ...DESKTOP_WORKSPACES.flatMap((workspace) => workspace.apps.map((app) => app.origin)),
]);

type Scope = {
  readonly parentId: number;
  readonly parentIsValid: () => boolean;
  readonly onBlockedNavigation?: (host: string) => void;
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
  return origin !== undefined && authOrigins.has(origin) ? origin : undefined;
}
export function isAuthAppSession(session: object): boolean {
  return appAuthOrigin(session) !== undefined;
}
export function isInitialPopupUrl(url: string, origin = CRM_ORIGIN): boolean {
  return authOrigins.has(origin) && url === `${origin}/_agent-native/oauth/popup`;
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
