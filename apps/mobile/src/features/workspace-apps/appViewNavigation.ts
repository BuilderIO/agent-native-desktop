/** Inline documents must pass WebView's scheme prefilter before the frame-aware check runs. */
export const WORKSPACE_APP_ORIGIN_WHITELIST = ["https://*", "http://*", "about:srcdoc"];

export function isWorkspaceAppLink(url: string): boolean {
  try {
    const { protocol } = new URL(url);
    return protocol === "https:" || protocol === "http:" || protocol === "mailto:";
  } catch {
    return false;
  }
}

/** The native host's document boundary; inline email bodies load in child frames. */
export function allowsAppViewNavigation(
  url: string,
  baseUrl: string,
  isTopFrame?: boolean,
): boolean {
  if (url === "about:blank") return true;
  try {
    const next = new URL(url);
    if (next.protocol === "about:" && next.pathname === "srcdoc" && !next.search)
      return isTopFrame === false;
    return (
      (next.protocol === "https:" || next.protocol === "http:") &&
      next.origin === new URL(baseUrl).origin
    );
  } catch {
    return false;
  }
}

export type AppViewRequestDecision = "allow" | "open-external" | "notice" | "block";

/**
 * Only a link the user tapped in the top document earns a message. Child frames (analytics, auth,
 * embeds) and automatic redirects that leave the app are refused without one.
 */
export function decideAppViewRequest(input: {
  readonly url: string;
  readonly baseUrl: string;
  readonly isTopFrame?: boolean;
  readonly navigationType?: string;
  readonly canOpenExternal: boolean;
}): AppViewRequestDecision {
  if (allowsAppViewNavigation(input.url, input.baseUrl, input.isTopFrame)) {
    // The GitHub callback runs in the system browser. Start there too so the
    // flow cookie never has to cross from the WebView into the browser.
    if (new URL(input.url).pathname.endsWith("/_agent-native/connections/oauth/github/start")) {
      return input.canOpenExternal && input.isTopFrame === true ? "open-external" : "block";
    }
    return "allow";
  }
  if (input.isTopFrame === false || input.navigationType !== "click") return "block";
  if (!input.canOpenExternal) return "block";
  return isWorkspaceAppLink(input.url) ? "open-external" : "notice";
}

// WKWebView can still report loading at didFinishNavigation. Only the iOS history shim
// adds navigationType to onLoadEnd, and its events must not interrupt a document load.
export function isWorkspaceDocumentLoadEnd(
  event: { readonly loading: boolean; readonly navigationType?: string },
  ios: boolean,
): boolean {
  return !ios || !event.loading || event.navigationType === undefined;
}
