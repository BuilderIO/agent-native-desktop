import type { Cookie, CookiesSetDetails, Session } from "electron";
import { session } from "electron";

// Apps keep separate sessions, so their own cookies never cross. Google's are the
// one exception: they live here between apps so each sign-in skips password and 2FA.
const IDENTITY_PARTITION = "persist:agent-native-google-identity";

export function googleCookieDetails(cookie: Cookie): CookiesSetDetails {
  const path = cookie.path ?? "/";
  return {
    url: `https://${(cookie.domain ?? "").replace(/^\./, "")}${path}`,
    name: cookie.name,
    value: cookie.value,
    path,
    ...(cookie.hostOnly ? {} : { domain: cookie.domain }),
    ...(cookie.secure === undefined ? {} : { secure: cookie.secure }),
    ...(cookie.httpOnly === undefined ? {} : { httpOnly: cookie.httpOnly }),
    ...(cookie.expirationDate === undefined ? {} : { expirationDate: cookie.expirationDate }),
    ...(cookie.sameSite === undefined ? {} : { sameSite: cookie.sameSite }),
  };
}

export async function copyGoogleCookies(
  from: Session,
  to: Session,
  isCurrent: () => boolean = () => true,
): Promise<void> {
  // A domain filter drops accounts.google.com's host-only cookies, and without
  // LSID Google falls back to its password challenge.
  const cookies = (await from.cookies.get({})).filter((cookie) =>
    /(^|\.)google\.com$/.test(cookie.domain ?? ""),
  );
  if (!isCurrent()) return;
  const results = await Promise.allSettled(
    cookies.map((cookie) => to.cookies.set(googleCookieDetails(cookie))),
  );
  const failed = results.filter((result) => result.status === "rejected").length;
  if (failed > 0) throw new Error(`${failed} of ${cookies.length} Google cookies did not copy`);
}

export const restoreGoogleIdentity = (appSession: Session, isCurrent?: () => boolean) =>
  copyGoogleCookies(session.fromPartition(IDENTITY_PARTITION), appSession, isCurrent);

export const saveGoogleIdentity = (appSession: Session, isCurrent?: () => boolean) =>
  copyGoogleCookies(appSession, session.fromPartition(IDENTITY_PARTITION), isCurrent);
