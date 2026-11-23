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
