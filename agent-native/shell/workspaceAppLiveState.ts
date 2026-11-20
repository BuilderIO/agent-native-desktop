// @effect-diagnostics globalFetch:off -- Serialized read-only guest request uses the app's own session.
export async function readWorkspaceAppLiveState(baseUrl: string): Promise<string | undefined> {
  try {
    const base = new URL(baseUrl);
    const mount = base.pathname.replace(/\/$/, "");
    if (
      location.origin !== base.origin ||
      !(location.pathname === mount || location.pathname.startsWith(`${mount}/`))
    )
      return;
    const tabId =
      sessionStorage.getItem(`agent-native:browser-tab-id:${mount}`) ??
      sessionStorage.getItem("agent-native:browser-tab-id");
    if (!tabId) return;
    const response = await fetch(`${mount}/_agent-native/webmcp/actions/view-screen`, {
      method: "POST",
      credentials: "same-origin",
      redirect: "error",
      cache: "no-store",
      headers: {
        "content-type": "application/json",
        "X-Agent-Native-Browser-Tab": tabId,
        "X-Request-Source": tabId,
      },
      body: "{}",
      signal: AbortSignal.timeout(1000),
    });
    if (!response.ok) return;
    const text = await response.text();
    let compact = text;
    try {
      const data: unknown = JSON.parse(text);
      if (typeof data === "object" && data !== null && !Array.isArray(data)) {
        const fields = Object.entries(data);
        const primary = fields.filter(([key]) =>
          /navigation|route|selected|selection|composer|draft|overlay|editor|pending|unsaved|workspace|time.?zone|focused|screen/i.test(
            key,
          ),
        );
        compact = JSON.stringify(
          Object.fromEntries([
            ...primary,
            ...fields.filter(([key]) => !primary.some(([kept]) => kept === key)),
          ]),
        );
      }
    } catch {
      /* Older apps can return a plain-text screen. */
    }
    return new TextDecoder().decode(new TextEncoder().encode(compact).slice(0, 3500));
  } catch {
    return;
  }
}
