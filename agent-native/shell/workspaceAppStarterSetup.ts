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

export type DispatchStarterSetupFailureCode =
  | "timeout"
  | "network"
  | "http"
  | "invalid-response"
  | "load-failed"
  | "session-unavailable";

export type DispatchStarterSetupFailure = {
  readonly code: DispatchStarterSetupFailureCode;
  readonly httpStatus?: number;
  /** Safe Chromium net error token (e.g. ERR_NAME_NOT_RESOLVED), never raw URLs or secrets. */
  readonly netError?: string;
};

const TIMEOUT_NET_ERRORS = new Set(["ERR_TIMED_OUT", "ERR_CONNECTION_TIMED_OUT"]);
const NETWORK_NET_ERRORS = new Set([
  "ERR_INTERNET_DISCONNECTED",
  "ERR_NETWORK_CHANGED",
  "ERR_NAME_NOT_RESOLVED",
  "ERR_CONNECTION_REFUSED",
  "ERR_CONNECTION_RESET",
  "ERR_CONNECTION_CLOSED",
  "ERR_CONNECTION_ABORTED",
  "ERR_CONNECTION_FAILED",
  "ERR_ADDRESS_UNREACHABLE",
  "ERR_PROXY_CONNECTION_FAILED",
  "ERR_TUNNEL_CONNECTION_FAILED",
  "ERR_NETWORK_ACCESS_DENIED",
]);

export function sanitizeNetError(value: unknown): string | undefined {
  const candidates: string[] = [];
  if (typeof value === "string") {
    candidates.push(value);
  } else if (typeof value === "object" && value !== null) {
    if ("code" in value && typeof value.code === "string") candidates.push(value.code);
    if ("message" in value && typeof value.message === "string") candidates.push(value.message);
  }
  for (const text of candidates) {
    const match = /\b(ERR_[A-Z0-9_]{1,64})\b/.exec(text);
    if (match?.[1]) return match[1];
  }
  return undefined;
}

export function classifyDispatchLoadFailure(value: unknown): DispatchStarterSetupFailure {
  const netError = sanitizeNetError(value);
  if (netError && TIMEOUT_NET_ERRORS.has(netError)) return { code: "timeout", netError };
  if (netError && NETWORK_NET_ERRORS.has(netError)) return { code: "network", netError };
  return { code: "load-failed", ...(netError ? { netError } : {}) };
}

const FAILURE_CODES = new Set<DispatchStarterSetupFailureCode>([
  "timeout",
  "network",
  "http",
  "invalid-response",
  "load-failed",
  "session-unavailable",
]);

function normalizeFailure(value: unknown): DispatchStarterSetupFailure | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined;
  const raw = value as Record<string, unknown>;
  if (
    typeof raw.code !== "string" ||
    !FAILURE_CODES.has(raw.code as DispatchStarterSetupFailureCode)
  ) {
    return undefined;
  }
  const httpStatus =
    typeof raw.httpStatus === "number" && Number.isInteger(raw.httpStatus)
      ? raw.httpStatus
      : undefined;
  const netError = sanitizeNetError(raw.netError);
  return {
    code: raw.code as DispatchStarterSetupFailureCode,
    ...(httpStatus !== undefined ? { httpStatus } : {}),
    ...(netError !== undefined ? { netError } : {}),
  };
}

export function normalizeDispatchStarterSetupReply(value: unknown): DispatchStarterSetupReply {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return { status: "unavailable", failure: { code: "invalid-response" } };
  }
  const raw = value as Record<string, unknown>;
  if (raw.status === "sign-in-required") return { status: "sign-in-required" };
  if (raw.status === "unavailable") {
    const failure = normalizeFailure(raw.failure);
    return failure ? { status: "unavailable", failure } : { status: "unavailable" };
  }
  if (raw.status === "applied") {
    if (
      typeof raw.id === "string" &&
      isDispatchStarterSetupId(raw.id) &&
      typeof raw.enabled === "boolean"
    ) {
      return { status: "applied", id: raw.id, enabled: raw.enabled };
    }
    return { status: "unavailable", failure: { code: "invalid-response" } };
  }
  if (raw.status === "ready") {
    if (
      typeof raw.overrides !== "object" ||
      raw.overrides === null ||
      Array.isArray(raw.overrides)
    ) {
      return { status: "unavailable", failure: { code: "invalid-response" } };
    }
    const overrides: Partial<Record<DispatchStarterSetupId, boolean>> = {};
    const sourceOverrides = raw.overrides as Record<string, unknown>;
    for (const id of DISPATCH_STARTER_SETUP_IDS) {
      if (!Object.hasOwn(sourceOverrides, id)) continue;
      if (typeof sourceOverrides[id] !== "boolean") {
        return { status: "unavailable", failure: { code: "invalid-response" } };
      }
      overrides[id] = sourceOverrides[id];
    }
    const reported = raw.available;
    if (
      reported !== undefined &&
      (!Array.isArray(reported) || reported.some((id) => typeof id !== "string"))
    ) {
      return { status: "unavailable", failure: { code: "invalid-response" } };
    }
    return {
      status: "ready",
      overrides,
      ...(reported === undefined
        ? {}
        : { available: DISPATCH_STARTER_SETUP_IDS.filter((id) => reported.includes(id)) }),
    };
  }
  return { status: "unavailable", failure: { code: "invalid-response" } };
}

export type DispatchStarterSetupReply =
  | {
      readonly status: "ready";
      readonly overrides: DispatchStarterSetupOverrides;
      readonly available?: readonly DispatchStarterSetupId[];
    }
  | { readonly status: "applied"; readonly id: DispatchStarterSetupId; readonly enabled: boolean }
  | { readonly status: "sign-in-required" }
  | {
      readonly status: "unavailable";
      readonly failure?: DispatchStarterSetupFailure;
    };

export function dispatchStarterSetupScript(
  origin: string,
  request: DispatchStarterSetupRequest,
): string {
  return `(${requestDispatchStarterSetup.toString()})(${JSON.stringify(origin)}, ${JSON.stringify(DISPATCH_STARTER_SETUP_IDS)}, ${JSON.stringify(request)})`;
}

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
    return { status: "unavailable", failure: { code: "invalid-response" } };

  const options = {
    credentials: "same-origin",
    mode: "same-origin",
    redirect: "error",
    cache: "no-store",
  } satisfies RequestInit;
  const timeoutMs = 10_000;
  try {
    const change =
      request.operation === "apply" ? { id: request.id, enabled: request.enabled } : null;
    if (change) {
      const capability = await fetch("/dispatch/_agent-native/ui-capability", {
        ...options,
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (capability.status === 401) return { status: "sign-in-required" };
      if (!capability.ok)
        return {
          status: "unavailable",
          failure: { code: "http", httpStatus: capability.status },
        };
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
        signal: AbortSignal.timeout(timeoutMs),
      },
    );
    if (response.status === 401) return { status: "sign-in-required" };
    if (!response.ok) {
      if (response.status === 403) {
        const body: unknown = await response.json().catch(() => null);
        if (
          typeof body === "object" &&
          body !== null &&
          "errorCode" in body &&
          body.errorCode === "signed_in_browser_required"
        )
          return { status: "sign-in-required" };
      }
      return {
        status: "unavailable",
        failure: { code: "http", httpStatus: response.status },
      };
    }
    const result: unknown = await response.json();
    if (typeof result !== "object" || result === null || Array.isArray(result))
      return { status: "unavailable", failure: { code: "invalid-response" } };
    if (change) {
      if (
        Object.keys(result).length !== 2 ||
        !("id" in result) ||
        result.id !== change.id ||
        !("enabled" in result) ||
        result.enabled !== change.enabled
      )
        return { status: "unavailable", failure: { code: "invalid-response" } };
      return { status: "applied", ...change };
    }
    if (
      !("overrides" in result) ||
      typeof result.overrides !== "object" ||
      result.overrides === null ||
      Array.isArray(result.overrides)
    )
      return { status: "unavailable", failure: { code: "invalid-response" } };
    const overrides: Partial<Record<DispatchStarterSetupId, boolean>> = {};
    const raw = result.overrides as Record<string, unknown>;
    for (const id of allowedIds) {
      if (!Object.hasOwn(raw, id)) continue;
      if (typeof raw[id] !== "boolean")
        return { status: "unavailable", failure: { code: "invalid-response" } };
      overrides[id] = raw[id];
    }
    const reported = "available" in result ? result.available : undefined;
    if (
      reported !== undefined &&
      (!Array.isArray(reported) || reported.some((id) => typeof id !== "string"))
    ) {
      return { status: "unavailable", failure: { code: "invalid-response" } };
    }
    return {
      status: "ready",
      overrides,
      ...(reported === undefined
        ? {}
        : { available: allowedIds.filter((id) => reported.includes(id)) }),
    };
  } catch (error) {
    if (error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError"))
      return { status: "unavailable", failure: { code: "timeout" } };
    if (error instanceof SyntaxError)
      return { status: "unavailable", failure: { code: "invalid-response" } };
    return { status: "unavailable", failure: { code: "network" } };
  }
}
