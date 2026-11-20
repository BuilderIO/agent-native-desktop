// @effect-diagnostics globalFetch:off globalDate:off - Serialized guest code uses browser globals.
import type { WorkspaceAppTabClaimResult } from "@t3tools/contracts";

// Serialized into the guest; it must use only its arguments and browser globals.
// Outside any tab, `navigate` and `view-screen` act on the app's last-used tab, recorded only
// while a window has focus, which a pane beside the chat rarely has. Record this pane's use.
export async function claimWorkspaceAppTab(baseUrl: string): Promise<WorkspaceAppTabClaimResult> {
  try {
    const base = new URL(baseUrl);
    const page = new URL(location.href);
    const mount = base.pathname.replace(/\/+$/, "");
    if (
      page.origin !== base.origin ||
      !(page.pathname === mount || page.pathname.startsWith(`${mount}/`)) ||
      /\/(sign-in|signin|login)(\/|$)/i.test(page.pathname)
    )
      return { code: "sign_in_required" };
    const storageKeys = [`agent-native:browser-tab-id:${mount}`, "agent-native:browser-tab-id"];
    let tabId: string | null = null;
    for (const key of storageKeys) {
      const value = sessionStorage.getItem(key);
      if (value !== null && /^[A-Za-z0-9_-]{1,96}$/.test(value)) {
        tabId = value;
        break;
      }
    }
    if (tabId === null) return { code: "claim_refused" };
    const target = new URL(`${mount}/_agent-native/application-state/browser-tab-used`, base);
    const response = await fetch(target.href, {
      method: "PUT",
      body: JSON.stringify({ usedAt: Date.now() }),
      credentials: "include",
      mode: "same-origin",
      redirect: "error",
      cache: "no-store",
      headers: {
        "content-type": "application/json",
        "X-Agent-Native-Browser-Tab": tabId,
        "X-Request-Source": tabId,
      },
      signal: AbortSignal.timeout(4000),
    });
    void response.arrayBuffer().catch(() => {});
    if (response.status === 401) return { code: "sign_in_required" };
    return response.ok ? { tabId } : { code: "claim_refused" };
  } catch {
    return { code: "claim_refused" };
  }
}
