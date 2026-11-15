/** The deep link the hosted apps send a finished mobile sign-in to. */
export const OAUTH_CALLBACK_URL = "agentnative://oauth-complete";

const AUTH_URL_PATH = "/_agent-native/google/auth-url";

const query = (url: string): URLSearchParams => {
  const start = url.indexOf("?");
  return new URLSearchParams(start < 0 ? "" : url.slice(start + 1).split("#")[0]);
};

const pathOf = (url: string) => url.replace(/^[a-z]+:\/\/[^/?#]+/i, "").split(/[?#]/)[0] ?? "";

/** The app's own address that starts a Google sign-in (the page navigates here from its button). */
export const isGoogleAuthStart = (url: string, origin: string) =>
  url.startsWith(`${origin}/`) && pathOf(url).endsWith(AUTH_URL_PATH);

/** Google's own sign-in page, reached when the server redirects onward. */
export const isGoogleConsent = (url: string) => /^https:\/\/accounts\.google\.com\//i.test(url);

export const oauthState = (url: string) => query(url).get("state");

/** The JSON form of the start address: it carries the `mobile` flag and no `redirect`. */
export function googleAuthJsonUrl(startUrl: string): string {
  const params = query(startUrl);
  params.delete("redirect");
  params.set("mobile", "1");
  return `${startUrl.split("?")[0]}?${params.toString()}`;
}

/** The token from a completed sign-in, only when its state is the one this device started. */
export function parseOAuthCallback(url: string, expectedState: string | null): string | null {
  if (!url.startsWith(OAUTH_CALLBACK_URL)) return null;
  const params = query(url);
  const token = params.get("token");
  const state = params.get("state");
  return token && expectedState !== null && state === expectedState ? token : null;
}

/**
 * The app's own session endpoint, asked with the token. The app is a cached page that reads its
 * sign-in from a cookie, so the token has to reach a server route that turns it into one first.
 */
export const sessionPromoteUrl = (baseUrl: string, token: string) =>
  `${baseUrl.replace(/\/$/, "")}/_agent-native/auth/session?_session=${encodeURIComponent(token)}`;

export const isSessionPromoteUrl = (url: string) =>
  /\/_agent-native\/auth\/session\?_session=/.test(url);
