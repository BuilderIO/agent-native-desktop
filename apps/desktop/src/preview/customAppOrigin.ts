import {
  appNavigationAllowed,
  currentAppUrlOverrides,
  LABS_ORIGIN,
} from "@agent-native/shell/appProfile";
import type { CustomAppPreviewMode } from "@t3tools/contracts/customApps";
import { isLocalPreviewAsset } from "@t3tools/shared/preview";
import { isPrivateNetworkHost } from "@t3tools/shared/hostClassification";
import type { Cookie, CookiesSetDetails, Session } from "electron";
import { parseAppUrlOverrides } from "@agent-native/shell/appUrlOverrides";

function isSmokeOverrideUrl(url: string): boolean {
  if (process.env.AGENT_NATIVE_DESKTOP_SMOKE !== "1" || !URL.canParse(url)) return false;
  const origins = [
    ...parseAppUrlOverrides(process.env.AGENT_NATIVE_APP_URL_OVERRIDES ?? "").values(),
  ].map((override) => new URL(override).origin);
  return origins.includes(new URL(url).origin);
}

const CUSTOM_ORIGIN = /^https:\/\/c-[0-9a-f]{12}--agent-native-labs-workspace\.netlify\.app$/;

export function localAppOrigin(url: string): string | null {
  try {
    const parsed = new URL(url);
    return parsed.protocol === "http:" &&
      parsed.hostname === "127.0.0.1" &&
      parsed.port &&
      !parsed.username &&
      !parsed.password
      ? parsed.origin
      : null;
  } catch {
    return null;
  }
}

export async function localAppRequestHeaders(
  browserSession: Pick<Session, "cookies">,
  url: string,
  requestHeaders: Record<string, string>,
  previewMode: (url: string) => Promise<CustomAppPreviewMode | null>,
  method = "GET",
): Promise<Record<string, string>> {
  const headers = Object.fromEntries(
    Object.entries(requestHeaders).filter(
      ([name]) =>
        name.toLowerCase() !== "x-agent-native-labs-session" && name.toLowerCase() !== "cookie",
    ),
  );
  if (!localAppOrigin(url)) return headers;
  const source = new URL(url);
  // The public shell loads identity after first paint. Local modules need neither the
  // preview registry on disk nor a trip to Chromium’s cookie store.
  const relative = source.pathname.replace(/^\/[^/]+/, "");
  if (
    method === "GET" &&
    ((!source.search && (relative === "" || relative === "/")) ||
      relative === "/sign-in" ||
      isLocalPreviewAsset(relative) ||
      source.pathname.startsWith("/@"))
  )
    return headers;
  // Never send Labs identity to an app running its own server.
  if ((await previewMode(url)) !== "labs") return headers;
  const cookies = await browserSession.cookies.get({ url: `${LABS_ORIGIN}${source.pathname}` });
  if (cookies.length === 0) return headers;
  return {
    ...headers,
    "x-agent-native-labs-session": cookies
      .map((cookie) => `${cookie.name}=${cookie.value}`)
      .join("; "),
  };
}

const LABS_SET_COOKIE = "x-agent-native-labs-set-cookie";
// Only Labs' short-lived UI capability may be written back; a preview must not replace the session.
const STORABLE_LABS_COOKIE = /^agent-native-ui-capability(?:$|[-_])/;
const SAME_SITE = { lax: "lax", strict: "strict", none: "no_restriction" } as const;

// Expiry is left to the server, which signs a short lifetime into the capability itself.
function labsSetCookie(header: string): CookiesSetDetails | null {
  const [pair = "", ...attributes] = header.split(";");
  const split = pair.indexOf("=");
  const name = pair.slice(0, split).trim();
  if (split < 1 || !STORABLE_LABS_COOKIE.test(name)) return null;
  const details: CookiesSetDetails = {
    url: LABS_ORIGIN,
    name,
    value: pair.slice(split + 1).trim(),
    path: "/",
  };
  for (const attribute of attributes) {
    const [rawKey = "", ...rest] = attribute.split("=");
    const key = rawKey.trim().toLowerCase();
    const value = rest.join("=").trim();
    if (key === "path" && value.startsWith("/")) details.path = value;
    else if (key === "secure") details.secure = true;
    else if (key === "httponly") details.httpOnly = true;
    else if (key === "samesite") {
      const sameSite = SAME_SITE[value.toLowerCase() as keyof typeof SAME_SITE];
      if (sameSite) details.sameSite = sameSite;
    }
  }
  return details;
}

export async function localAppResponseHeaders(
  browserSession: Pick<Session, "cookies">,
  url: string,
  responseHeaders: Record<string, string[]>,
  previewMode: (url: string) => Promise<CustomAppPreviewMode | null>,
): Promise<Record<string, string[]>> {
  const forwarded = Object.entries(responseHeaders)
    .filter(([name]) => name.toLowerCase() === LABS_SET_COOKIE)
    .flatMap(([, values]) => values);
  const headers = Object.fromEntries(
    Object.entries(responseHeaders).filter(([name]) => name.toLowerCase() !== LABS_SET_COOKIE),
  );
  if (forwarded.length === 0 || !localAppOrigin(url) || (await previewMode(url)) !== "labs")
    return headers;
  await Promise.all(
    forwarded
      .map(labsSetCookie)
      .filter((cookie) => cookie !== null)
      .map((cookie) => browserSession.cookies.set(cookie)),
  );
  return headers;
}

export function customAppOrigin(url: string): string | null {
  try {
    const parsed = new URL(url);
    return !parsed.username && !parsed.password && CUSTOM_ORIGIN.test(parsed.origin)
      ? parsed.origin
      : null;
  } catch {
    return null;
  }
}

export function customAppNavigationAllowed(url: string, appOrigin: string): boolean {
  return (
    (process.env.AGENT_NATIVE_DESKTOP_SMOKE === "1" && isSmokeOverrideUrl(url)) ||
    appNavigationAllowed(url, appOrigin) ||
    (appOrigin === LABS_ORIGIN && customAppOrigin(url) !== null)
  );
}

export function customAppCookie(cookie: Cookie, origin: string): CookiesSetDetails {
  if (customAppOrigin(origin) !== origin) throw new Error("Invalid custom app origin");
  return {
    url: origin,
    name: cookie.name,
    value: cookie.value,
    ...(cookie.path === undefined ? {} : { path: cookie.path }),
    ...(cookie.secure === undefined ? {} : { secure: cookie.secure }),
    ...(cookie.httpOnly === undefined ? {} : { httpOnly: cookie.httpOnly }),
    sameSite: cookie.sameSite,
    ...(!cookie.session && cookie.expirationDate !== undefined
      ? { expirationDate: cookie.expirationDate }
      : {}),
  };
}

export async function copyCustomAppCookies(browserSession: Pick<Session, "cookies">, url: string) {
  const origin = customAppOrigin(url);
  if (!origin) throw new Error("Invalid custom app URL");
  const source = new URL(url);
  const cookies = await browserSession.cookies.get({ url: `${LABS_ORIGIN}${source.pathname}` });
  await Promise.all(
    cookies.map((cookie) => browserSession.cookies.set(customAppCookie(cookie, origin))),
  );
}

function staysAtOrigin(url: string, origin: string): boolean {
  if (/^(?:about|data):/i.test(url)) return true;
  const parsed = URL.parse(url.replace(/^ws(?=s?:)/i, "http"));
  return parsed !== null && parsed.origin === origin && !parsed.username && !parsed.password;
}

/** An overridden app's pane reaches its own address only, and no other pane reaches a local page. */
function overrideCancels(
  appOrigin: string,
  request: { resourceType: string; url: string },
): boolean | null {
  const overrides = [...currentAppUrlOverrides().values()];
  if (overrides.length === 0) return null;
  if (overrides.some((override) => new URL(override).origin === appOrigin))
    return !staysAtOrigin(request.url, appOrigin);
  const host = URL.parse(request.url)?.hostname;
  return (request.resourceType === "mainFrame" || request.resourceType === "subFrame") &&
    host &&
    isPrivateNetworkHost(host) &&
    !staysAtOrigin(request.url, appOrigin)
    ? true
    : null;
}

// Pausing the request covers renderer loads, reloads, and main-process navigation alike.
export function prepareCustomAppRequest(
  browserSession: Pick<Session, "cookies">,
  appOrigin: string,
  request: { resourceType: string; url: string },
  callback: (response: { cancel: boolean }) => void,
  localPreviewMode: (url: string) => Promise<CustomAppPreviewMode | null> = async () => null,
): boolean {
  if (
    appOrigin === LABS_ORIGIN &&
    (request.resourceType === "mainFrame" || request.resourceType === "subFrame") &&
    localAppOrigin(request.url)
  ) {
    void localPreviewMode(request.url).then(
      (mode) => callback({ cancel: mode === null }),
      () => callback({ cancel: true }),
    );
    return true;
  }
  const cancel = overrideCancels(appOrigin, request);
  if (cancel !== null) {
    callback({ cancel });
    return true;
  }
  if (
    appOrigin !== LABS_ORIGIN ||
    request.resourceType !== "mainFrame" ||
    customAppOrigin(request.url) === null
  )
    return false;
  void copyCustomAppCookies(browserSession, request.url).then(
    () => callback({ cancel: false }),
    () => callback({ cancel: true }),
  );
  return true;
}
