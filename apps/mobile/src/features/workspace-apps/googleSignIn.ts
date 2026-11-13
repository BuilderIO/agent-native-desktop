import * as WebBrowser from "expo-web-browser";

import {
  OAUTH_CALLBACK_URL,
  googleAuthJsonUrl,
  isGoogleAuthStart,
  isGoogleConsent,
  oauthState,
  parseOAuthCallback,
} from "./oauthCallback";

export { isGoogleAuthStart, isGoogleConsent };

/**
 * Google refuses sign-in inside an embedded page, so the sign-in runs in the system browser
 * sheet and returns a session token for the app to adopt. Null when it did not finish.
 */
export async function signInWithGoogle(startUrl: string): Promise<string | null> {
  let googleUrl = startUrl;
  if (!isGoogleConsent(startUrl)) {
    const response = await fetch(googleAuthJsonUrl(startUrl), {
      headers: { Accept: "application/json" },
    });
    const payload = (await response.json()) as { url?: unknown };
    if (!response.ok || typeof payload.url !== "string") return null;
    googleUrl = payload.url;
  }
  const state = oauthState(googleUrl);
  const result = await WebBrowser.openAuthSessionAsync(googleUrl, OAUTH_CALLBACK_URL);
  return result.type === "success" ? parseOAuthCallback(result.url, state) : null;
}
