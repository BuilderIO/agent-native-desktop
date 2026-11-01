export const CRM_ORIGIN = "https://beta.crm-2.agent-native.com";
const POPUP_URL = `${CRM_ORIGIN}/_agent-native/oauth/popup`;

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
  if (!isCrmSession(session)) throw new Error("Unknown app session for navigation feedback");
  let reporters = navigationReporters.get(session);
  if (!reporters) navigationReporters.set(session, (reporters = new Map()));
  reporters.set(id, report);
  return () => {
    if (reporters.get(id) === report) reporters.delete(id);
  };
}

export function notifyBlockedNavigation(session: object, id: number | undefined): void {
  if (id === undefined || !isCrmSession(session)) return;
  const popup = popups.get(session)?.get(id);
  if (popup?.parentIsValid()) popup.onBlockedNavigation?.();
  else navigationReporters.get(session)?.get(id)?.();
}

export function registerAppSession(session: object, origin: string): void {
  sessions.set(session, origin);
}
export function isCrmSession(session: object): boolean {
  return sessions.get(session) === CRM_ORIGIN;
}
export function isInitialPopupUrl(url: string): boolean {
  return url === POPUP_URL;
}
export function registerAuthPopup(session: object, id: number, scope: Scope): boolean {
  if (!isCrmSession(session) || id === scope.parentId || !scope.parentIsValid()) return false;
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
export function allowGoogleNavigation(
  session: object,
  id: number | undefined,
  url: string,
): boolean {
  if (id === undefined || !isCrmSession(session)) return false;
  const scope = popups.get(session)?.get(id);
  if (!scope || !scope.parentIsValid()) return false;
  try {
    const parsed = new URL(url);
    return (
      parsed.protocol === "https:" &&
      parsed.host === "accounts.google.com" &&
      !parsed.username &&
      !parsed.password
    );
  } catch {
    return false;
  }
}
