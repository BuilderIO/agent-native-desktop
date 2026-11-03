import { DESKTOP_WORKSPACES } from "./appProfile.ts";

export const CRM_ORIGIN = "https://beta.crm-2.agent-native.com";
const authOrigins = new Set([
  CRM_ORIGIN,
  ...DESKTOP_WORKSPACES.flatMap((workspace) => workspace.apps.map((app) => app.origin)),
]);

type Scope = {
  readonly parentId: number;
  readonly parentIsValid: () => boolean;
  readonly onBlockedNavigation?: () => void;
};
const sessions = new WeakMap<object, string>();
const popups = new WeakMap<object, Map<number, Scope>>();
const navigationReporters = new WeakMap<object, Map<number, () => void>>();

export function registerAppNavigationReporter(
  session: object,
  id: number,
  report: () => void,
): () => void {
  if (!isAuthAppSession(session)) throw new Error("Unknown app session for navigation feedback");
  let reporters = navigationReporters.get(session);
  if (!reporters) navigationReporters.set(session, (reporters = new Map()));
  reporters.set(id, report);
  return () => {
    if (reporters.get(id) === report) reporters.delete(id);
  };
}

export function notifyBlockedNavigation(session: object, id: number | undefined): void {
  if (id === undefined || !isAuthAppSession(session)) return;
  const popup = popups.get(session)?.get(id);
  if (popup?.parentIsValid()) popup.onBlockedNavigation?.();
  else navigationReporters.get(session)?.get(id)?.();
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
// Google's own sign-in chain: after a challenge such as 2-Step Verification it sets the session on
// accounts.youtube.com and can show follow-up prompts on gds.google.com before returning to the app.
const GOOGLE_SIGN_IN_HOSTS = new Set([
  "accounts.google.com",
  "accounts.youtube.com",
  "gds.google.com",
]);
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
      GOOGLE_SIGN_IN_HOSTS.has(parsed.host) &&
      !parsed.username &&
      !parsed.password
    );
  } catch {
    return false;
  }
}
