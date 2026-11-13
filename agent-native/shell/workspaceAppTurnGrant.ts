// @effect-diagnostics globalFetch:off - Serialized guest code uses the signed-in browser session.
import type { WorkspaceAppTurnGrantResult } from "@t3tools/contracts";

// Provisional hosted contract: keep every endpoint-specific choice here.
export const TURN_GRANT_MINT = {
  // The host mints only for a page holding its short-lived UI capability cookie.
  capabilityPath: "_agent-native/ui-capability",
  path: "_agent-native/actions/mint-turn-grant",
  method: "POST",
  query: { frontend: "1" },
  body: () => ({}),
  responseField: "grantId",
};

// Serialized into the guest; it must use only its arguments and browser globals.
export async function mintWorkspaceAppTurnGrant(
  baseUrl: string,
  protocol: Omit<typeof TURN_GRANT_MINT, "body"> & { body: unknown },
): Promise<WorkspaceAppTurnGrantResult> {
  try {
    const base = new URL(baseUrl);
    const page = new URL(location.href);
    const basePath = base.pathname.replace(/\/+$/, "");
    const embedded = window as typeof window & {
      __AGENT_NATIVE_EXTERNAL_EMBED?: unknown;
      __agentNativeExternalEmbedRuntimeInstalled?: boolean;
    };
    if (
      page.origin !== base.origin ||
      !(page.pathname === basePath || page.pathname.startsWith(`${basePath}/`)) ||
      embedded.__AGENT_NATIVE_EXTERNAL_EMBED ||
      embedded.__agentNativeExternalEmbedRuntimeInstalled ||
      page.searchParams.has("__an_embed_token")
    )
      return { code: "sign_in_required" };
    base.pathname = `${basePath}/`;
    base.search = "";
    base.hash = "";
    const capability = new URL(protocol.capabilityPath, base);
    const target = new URL(protocol.path, base);
    if (target.origin !== page.origin || capability.origin !== page.origin)
      return { code: "mint_refused" };
    const capabilityResponse = await fetch(capability.href, {
      credentials: "include",
      mode: "same-origin",
      redirect: "error",
      cache: "no-store",
      signal: AbortSignal.timeout(4000),
    });
    void capabilityResponse.arrayBuffer().catch(() => {});
    if (capabilityResponse.status === 401) return { code: "sign_in_required" };
    if (!capabilityResponse.ok)
      return { code: "mint_refused", httpStatus: capabilityResponse.status };
    target.search = new URLSearchParams(protocol.query).toString();
    const response = await fetch(target.href, {
      method: protocol.method,
      body: JSON.stringify(protocol.body),
      credentials: "include",
      mode: "same-origin",
      redirect: "error",
      cache: "no-store",
      headers: { "content-type": "application/json", "X-Agent-Native-Frontend": "1" },
      signal: AbortSignal.timeout(4000),
    });
    if (response.status === 401) return { code: "sign_in_required" };
    if (!response.ok) return { code: "mint_refused", httpStatus: response.status };
    const value = (await response.json().catch(() => null)) as Record<string, unknown> | null;
    const nested = value?.result;
    const grantId =
      value?.[protocol.responseField] ??
      (typeof nested === "object" && nested !== null
        ? (nested as Record<string, unknown>)[protocol.responseField]
        : undefined);
    if (
      typeof grantId !== "string" ||
      !/^[\x21-\x7E]{1,512}$/.test(grantId) ||
      grantId !== grantId.trim()
    )
      return { code: "mint_refused", httpStatus: response.status };
    return { grantId };
  } catch {
    return { code: "mint_refused" };
  }
}
