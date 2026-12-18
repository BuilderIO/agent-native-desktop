// @effect-diagnostics globalFetch:off - Serialized guest code uses the signed-in browser session.

// Delivered to the app guest from Desktop settings, without a Dispatch account override.
export const GUEST_STARTER_APPS = {
  "clips-copy-chapters": "clips",
  "clips-loop-selection": "clips",
  "design-stress-text": "design",
  "design-check-tap-zones": "design",
} as const;

export const DISPATCH_STARTER_SETUP_APPS = {
  "mail-priority-inbox": ["mail-2"],
  "mail-split-pane": ["mail-2"],
  "mail-compose-dock": ["mail-2"],
  "slack-priority-feed": ["slack-2"],
  "tasks-meeting-follow-ups": ["tasks-2"],
  "calendar-focus-blocks": ["calendar-2"],
  "calendar-meeting-briefs": ["calendar-2"],
  "meetings-to-tasks": ["meeting-notes-2"],
  "local-assistant-mentions": ["content-2", "slack-2"],
  "merge-review-draft-tray": ["merge-2"],
  "mail-unanswered-questions": ["mail-2"],
  "calendar-conflict-preview": ["calendar-2"],
  "slack-new-replies": ["slack-2"],
  "content-promise-checklist": ["content-2"],
} as const;
export type DispatchStarterSetupId = keyof typeof DISPATCH_STARTER_SETUP_APPS;
export const DISPATCH_STARTER_SETUP_IDS = Object.keys(
  DISPATCH_STARTER_SETUP_APPS,
) as readonly DispatchStarterSetupId[];

export function isDispatchStarterSetupId(id: string): id is DispatchStarterSetupId {
  return DISPATCH_STARTER_SETUP_IDS.some((known) => known === id);
}

export type DispatchStarterSetupChange = {
  readonly id: DispatchStarterSetupId;
  readonly enabled: boolean;
};

export type DispatchStarterSetupRequest =
  | { readonly operation: "read" }
  | ({ readonly operation: "apply" } & DispatchStarterSetupChange);

export type DispatchStarterSetupOverrides = Readonly<
  Partial<Record<DispatchStarterSetupId, boolean>>
>;

export type DispatchStarterSetupReply =
  | {
      readonly status: "ready";
      readonly overrides: DispatchStarterSetupOverrides;
      readonly available?: readonly DispatchStarterSetupId[] | undefined;
    }
  | { readonly status: "applied"; readonly id: DispatchStarterSetupId; readonly enabled: boolean }
  | { readonly status: "sign-in-required" | "unavailable" };

// Electron runs this function in the Dispatch document. Keep its inputs independent of the host's modules.
export async function requestDispatchStarterSetup(
  origin: string,
  allowedIds: readonly DispatchStarterSetupId[],
  request: DispatchStarterSetupRequest,
): Promise<DispatchStarterSetupReply> {
  const page = new URL(location.href);
  const embedded = window as typeof window & {
    __AGENT_NATIVE_EXTERNAL_EMBED?: unknown;
    __agentNativeExternalEmbedRuntimeInstalled?: boolean;
  };
  if (
    page.origin !== origin ||
    !(page.pathname === "/dispatch" || page.pathname.startsWith("/dispatch/")) ||
    embedded.__AGENT_NATIVE_EXTERNAL_EMBED ||
    embedded.__agentNativeExternalEmbedRuntimeInstalled ||
    page.searchParams.has("__an_embed_token")
  )
    return { status: "sign-in-required" };
  if (request.operation === "apply" && !allowedIds.includes(request.id))
    return { status: "unavailable" };

  const options = {
    credentials: "same-origin",
    mode: "same-origin",
    redirect: "error",
    cache: "no-store",
  } satisfies RequestInit;
  try {
    const change =
      request.operation === "apply" ? { id: request.id, enabled: request.enabled } : null;
    if (change) {
      const capability = await fetch("/dispatch/_agent-native/ui-capability", {
        ...options,
        signal: AbortSignal.timeout(4000),
      });
      if (capability.status === 401) return { status: "sign-in-required" };
      if (!capability.ok) return { status: "unavailable" };
    }
    const response = await fetch(
      change
        ? "/dispatch/_agent-native/actions/apply-starter-setup?frontend=1"
        : "/dispatch/_agent-native/actions/get-starter-setup-overrides",
      {
        ...options,
        method: change ? "POST" : "GET",
        headers: {
          accept: "application/json",
          "X-Agent-Native-Frontend": "1",
          ...(change ? { "content-type": "application/json" } : {}),
        },
        ...(change ? { body: JSON.stringify(change) } : {}),
        signal: AbortSignal.timeout(4000),
      },
    );
    if (response.status === 401) return { status: "sign-in-required" };
    if (!response.ok) return { status: "unavailable" };
    const result: unknown = await response.json();
    if (typeof result !== "object" || result === null || Array.isArray(result))
      return { status: "unavailable" };
    if (change) {
      if (
        Object.keys(result).length !== 2 ||
        !("id" in result) ||
        result.id !== change.id ||
        !("enabled" in result) ||
        result.enabled !== change.enabled
      )
        return { status: "unavailable" };
      return { status: "applied", ...change };
    }
    if (
      !("overrides" in result) ||
      typeof result.overrides !== "object" ||
      result.overrides === null ||
      Array.isArray(result.overrides)
    )
      return { status: "unavailable" };
    const overrides: Partial<Record<DispatchStarterSetupId, boolean>> = {};
    const raw = result.overrides as Record<string, unknown>;
    for (const id of allowedIds) {
      if (!Object.hasOwn(raw, id)) continue;
      if (typeof raw[id] !== "boolean") return { status: "unavailable" };
      overrides[id] = raw[id];
    }
    const reported = "available" in result ? result.available : undefined;
    if (
      reported !== undefined &&
      (!Array.isArray(reported) || reported.some((id) => typeof id !== "string"))
    ) {
      return { status: "unavailable" };
    }
    return {
      status: "ready",
      overrides,
      ...(reported === undefined
        ? {}
        : { available: allowedIds.filter((id) => reported.includes(id)) }),
    };
  } catch {
    return { status: "unavailable" };
  }
}
