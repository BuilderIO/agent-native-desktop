import type {
  ClientTelemetryEventName,
  ClientTelemetryProperties,
  EnvironmentId,
  TelemetryTrackInput,
} from "@t3tools/contracts";

type DesktopEventTransport = (environmentId: EnvironmentId, input: TelemetryTrackInput) => void;
type EnvironmentIdReader = () => EnvironmentId | null;

const MAX_QUEUED_EVENTS = 50;
const ERROR_DEDUPE_WINDOW_MS = 30_000;
const MAX_ERROR_DEDUPE_ENTRIES = 64;

const pendingQueue: Array<TelemetryTrackInput> = [];
const recentErrors = new Map<string, number>();

let transport: DesktopEventTransport | null = null;
let readEnvironmentId: EnvironmentIdReader = () => null;

export function configureDesktopAnalytics(config: {
  readonly send: DesktopEventTransport;
  readonly getPrimaryEnvironmentId: EnvironmentIdReader;
}): void {
  transport = config.send;
  readEnvironmentId = config.getPrimaryEnvironmentId;
  const environmentId = readEnvironmentId();
  if (environmentId !== null) {
    flushPending(environmentId);
  }
}

export function setDesktopEventTransportForTest(next: DesktopEventTransport | null): void {
  transport = next;
  readEnvironmentId = () => null;
  pendingQueue.length = 0;
  recentErrors.clear();
  lastScreenKey = null;
  appEntered = false;
}

/**
 * The route template (`/settings/providers`, `/:environmentId/:threadId`), never the resolved
 * path, so thread and project ids cannot reach analytics. Pathless layout segments (`_chat`) drop.
 */
export function routeTemplate(routeId: string): string {
  const segments = routeId
    .split("/")
    .filter((segment) => segment !== "" && !segment.startsWith("_"))
    .map((segment) => (segment.startsWith("$") ? `:${segment.slice(1) || "splat"}` : segment));
  return `/${segments.join("/")}`;
}

let lastScreenKey: string | null = null;
let appEntered = false;

/** One `pageview` per distinct route (and open app), however often the router re-renders. */
export function trackScreenView(routeId: string, appId?: string | null): void {
  const route = routeTemplate(routeId);
  const key = `${route}|${appId ?? ""}`;
  if (key === lastScreenKey) return;
  lastScreenKey = key;
  trackDesktopEvent("pageview", { route, ...(appId ? { appId } : {}) });
  if (!appEntered) {
    appEntered = true;
    trackDesktopEvent("app_entered", { route });
  }
}

export function classifyErrorCategory(error: unknown): string {
  const raw =
    error instanceof Error
      ? `${error.name} ${error.message}`
      : typeof error === "string"
        ? error
        : "";
  const text = raw.toLowerCase();
  if (text.includes("cancel") || text.includes("abort")) return "cancelled";
  if (text.includes("timeout") || text.includes("timed out")) return "timeout";
  if (
    text.includes("network") ||
    text.includes("failed to fetch") ||
    text.includes("offline") ||
    text.includes("econn") ||
    text.includes("enotfound")
  ) {
    return "network";
  }
  if (
    text.includes("sign-in") ||
    text.includes("sign in") ||
    text.includes("unauth") ||
    text.includes("401") ||
    text.includes("403")
  ) {
    return "auth";
  }
  if (text.includes("conflict")) return "conflict";
  if (text.includes("not found") || text.includes("not-found") || text.includes("enoent")) {
    return "not_found";
  }
  if (text.includes("permission") || text.includes("denied") || text.includes("eacces")) {
    return "permission";
  }
  return "unknown";
}

export function safeErrorName(error: unknown): string {
  const raw =
    error instanceof Error
      ? error.name
      : typeof error === "object" && error !== null && "_tag" in error
        ? String((error as { readonly _tag: unknown })._tag)
        : typeof error === "string"
          ? "error"
          : "unknown_error";
  const cleaned = raw.replace(/[^A-Za-z0-9_.-]/g, "").slice(0, 64);
  return cleaned || "error";
}

function sanitizeProperties(
  properties?: ClientTelemetryProperties,
): ClientTelemetryProperties | undefined {
  if (!properties) return undefined;
  const cleaned: Record<string, string | number | boolean> = {};
  for (const [key, value] of Object.entries(properties)) {
    if (value === undefined) continue;
    if (typeof value === "string") {
      const trimmed = value.trim();
      if (trimmed !== "") cleaned[key] = trimmed.slice(0, 160);
    } else if (typeof value === "number") {
      if (Number.isFinite(value) && value >= 0) cleaned[key] = Math.round(value);
    } else if (typeof value === "boolean") {
      cleaned[key] = value;
    }
  }
  return Object.keys(cleaned).length > 0 ? (cleaned as ClientTelemetryProperties) : undefined;
}

function flushPending(environmentId: EnvironmentId): void {
  if (pendingQueue.length === 0 || transport === null) return;
  const batch = pendingQueue.splice(0, pendingQueue.length);
  for (const item of batch) {
    try {
      transport(environmentId, item);
    } catch {
      // Analytics is best-effort and must never throw into callers.
    }
  }
}

export function trackDesktopEvent(
  event: ClientTelemetryEventName,
  properties?: ClientTelemetryProperties,
  explicitEnvironmentId?: EnvironmentId | null,
): void {
  const sanitized = sanitizeProperties(properties);
  const input: TelemetryTrackInput = sanitized ? { event, properties: sanitized } : { event };
  const environmentId = explicitEnvironmentId ?? readEnvironmentId();
  if (environmentId === null || transport === null) {
    if (pendingQueue.length >= MAX_QUEUED_EVENTS) pendingQueue.shift();
    pendingQueue.push(input);
    return;
  }
  flushPending(environmentId);
  try {
    transport(environmentId, input);
  } catch {
    // Analytics is best-effort and must never throw into callers.
  }
}

export function trackDesktopError(
  source: string,
  error: unknown,
  extra?: Omit<ClientTelemetryProperties, "source" | "errorCategory" | "errorName">,
  explicitEnvironmentId?: EnvironmentId | null,
): void {
  const errorCategory = classifyErrorCategory(error);
  const errorName = safeErrorName(error);
  const dedupeKey = `${source}:${errorCategory}:${errorName}:${extra?.appId ?? ""}:${extra?.modId ?? ""}`;
  const now = Date.now();
  const previous = recentErrors.get(dedupeKey);
  if (previous !== undefined && now - previous < ERROR_DEDUPE_WINDOW_MS) {
    return;
  }
  if (recentErrors.size >= MAX_ERROR_DEDUPE_ENTRIES) {
    recentErrors.clear();
  }
  recentErrors.set(dedupeKey, now);
  trackDesktopEvent(
    "desktop.error",
    {
      ...extra,
      source,
      errorCategory,
      errorName,
    },
    explicitEnvironmentId,
  );
}
