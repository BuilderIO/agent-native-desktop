import { isChunkLoadError, isChunkLoadMessage } from "./chunkReloadGuard";
import { DESKTOP_NATIVE_WORKSPACES, isBuilderOnlyLabsApp } from "@agent-native/shell/appProfile";
import { artcraftCatalog } from "@agent-native/shell/artcraftCatalog";
import { isSourceEditableEditor } from "@agent-native/shell/editorSources";
import * as Schema from "effect/Schema";
import {
  type ClientTelemetryEventName,
  PublishIntentEntry,
  StoreAppViewSource,
  OnboardingApp,
  OnboardingGoal,
  OnboardingGroup,
  DownloadReason,
  InstallAttempts,
  InstallRecovery,
  ClientTelemetryProperties,
  type TelemetryTrackInput,
} from "@t3tools/contracts/telemetry";
import {
  ReviewedFailure,
  ReviewedFailureCause,
  ReviewedFailureStage,
} from "@t3tools/contracts/reviewedMods";
import { type DesktopProcessExit } from "@t3tools/contracts/ipc";
import { type EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { currentReplaySession } from "./sessionRecording";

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

export function stopDesktopAnalytics(): void {
  transport = null;
  readEnvironmentId = () => null;
  pendingQueue.length = 0;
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
  // Desktop's own reasons for a native app that did not open.
  if (/\binstall .+ before opening it/.test(text)) return "not_found";
  if (/could not verify .+ reinstall it/.test(text)) return "verification";
  if (text.includes("exited immediately")) return "startup";
  if (text.includes("layout.json")) return "settings";
  return "unknown";
}

const standardErrorNames = new Set([
  "Error",
  "TypeError",
  "SyntaxError",
  "ReferenceError",
  "RangeError",
  "URIError",
  "EvalError",
  "AggregateError",
  "AbortError",
  "TimeoutError",
  "NetworkError",
  "StartupSlowError",
]);

export function safeErrorName(error: unknown): string {
  if (error instanceof Error) {
    const name = error.name;
    return standardErrorNames.has(name) ? name : Error.name;
  }
  return typeof error === "string" ? "error" : "unknown_error";
}

// Workspace catalog paths can be user-chosen. Only use the bundled catalog for analytics.
const workspaceAppIds = new Set(
  DESKTOP_NATIVE_WORKSPACES.flatMap((workspace) => workspace.apps.map((app) => app.appId)),
);

const isInstallRecovery = Schema.is(InstallRecovery);
const isDownloadReason = Schema.is(DownloadReason);
const isInstallAttempts = Schema.is(InstallAttempts);
const isPublishIntentEntry = Schema.is(PublishIntentEntry);
const isStoreAppViewSource = Schema.is(StoreAppViewSource);
const onboardingSources = new Set(["welcome", "settings", "connect_ai"]);
const onboardingPlans = new Set(["chatgpt", "claude", "builder", "more_providers"]);
const isOnboardingGroup = Schema.is(OnboardingGroup);
const isOnboardingApp = Schema.is(OnboardingApp);
const isOnboardingGoal = Schema.is(OnboardingGoal);
const isModFailure = Schema.is(ReviewedFailure.fields.kind);
const isModFailureStage = Schema.is(ReviewedFailureStage);
const isModFailureCause = Schema.is(ReviewedFailureCause);

const COMMUNITY_LISTING_ID =
  /^community:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function isReviewedApp(id: string) {
  return id === "t3" || isSourceEditableEditor(id);
}

function isReportableApp(event: ClientTelemetryEventName, id: string, reviewed: boolean) {
  if (id.startsWith("local:") || id.startsWith("anapp-")) return false;
  if (reviewed) return isReviewedApp(id);
  if (event.startsWith("onboarding.")) return isOnboardingApp(id);
  // A removal names an app the user chose, so only a catalog ID may ride along.
  if (event === "desktop.app.removed") {
    return (
      isReviewedApp(id) ||
      id === "dispatch" ||
      workspaceAppIds.has(id) ||
      isBuilderOnlyLabsApp(id) ||
      artcraftCatalog.some((app) => app.id === id)
    );
  }
  if (event === "pageview" || event === "desktop.app.chat_sent") {
    return (
      id === "dispatch" ||
      workspaceAppIds.has(id) ||
      isBuilderOnlyLabsApp(id) ||
      isSourceEditableEditor(id)
    );
  }
  return true;
}

function sanitizeProperties(
  event: ClientTelemetryEventName,
  properties?: ClientTelemetryProperties,
): ClientTelemetryProperties | undefined {
  if (!properties) return undefined;
  const reviewed = properties.modKind === "reviewed";
  const cleaned: Record<string, string | number | boolean> = {};
  for (const [key, value] of Object.entries(properties)) {
    if (value === undefined || !Object.hasOwn(ClientTelemetryProperties.fields, key)) continue;
    if (key === "downloadReason") {
      if (event === "desktop.app.install_failed" && isDownloadReason(value))
        cleaned.downloadReason = value;
      continue;
    }
    if (key === "installAttempts" || key === "installRecovery") {
      if (
        properties.source === "store" &&
        (event === "desktop.app.installed" ||
          event === "desktop.app.install_cancelled" ||
          event === "desktop.app.install_failed" ||
          event === "desktop.app.install_unverified")
      ) {
        if (key === "installAttempts" && isInstallAttempts(value)) cleaned.installAttempts = value;
        if (key === "installRecovery" && isInstallRecovery(value)) cleaned.installRecovery = value;
      }
      continue;
    }
    if (key === "stage" && event.startsWith("desktop.app.")) {
      if (
        value === "agent_timeout" &&
        (event === "desktop.app.installed" ||
          event === "desktop.app.install_failed" ||
          event === "desktop.app.install_unverified")
      )
        cleaned.stage = value;
      continue;
    }
    if (typeof value === "string") {
      const trimmed = value.trim();
      if (key === "source" && event.startsWith("onboarding.") && !onboardingSources.has(trimmed))
        continue;
      if (key === "plan" && !onboardingPlans.has(trimmed)) continue;
      if (key === "onboardingGroup" && !isOnboardingGroup(trimmed)) continue;
      if (key === "goal" && !isOnboardingGoal(trimmed)) continue;
      if (
        key === "source" &&
        event.startsWith("desktop.publish_") &&
        !isPublishIntentEntry(trimmed)
      )
        continue;
      if (key === "source" && event.startsWith("desktop.store.") && !isStoreAppViewSource(trimmed))
        continue;
      if (key === "appId") {
        if (trimmed.startsWith("community:")) {
          if (event === "desktop.app.installed" && COMMUNITY_LISTING_ID.test(trimmed)) {
            cleaned.appId = trimmed.toLowerCase();
          }
          continue;
        }
        if (!isReportableApp(event, trimmed, reviewed)) continue;
      }
      if (key === "modId" && trimmed.startsWith("community:")) {
        if (event === "desktop.mod.install_finished" && COMMUNITY_LISTING_ID.test(trimmed)) {
          cleaned.modId = trimmed.toLowerCase();
        }
        continue;
      }
      if (
        key === "errorCategory" &&
        event === "desktop.mod.install_finished" &&
        !isModFailure(trimmed)
      )
        continue;
      // On this event `stage` is the failed tool step and `errorName` its cause. Both are closed.
      if (
        event === "desktop.mod.install_finished" &&
        ((key === "stage" && !isModFailureStage(trimmed)) ||
          (key === "errorName" && !isModFailureCause(trimmed)))
      )
        continue;
      if (key === "modId" && reviewed) {
        const app = /^([^:]+):[a-f0-9]{64}$/.exec(trimmed)?.[1];
        if (!app || !isReviewedApp(app)) continue;
      }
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
  if (transport === null) return;
  const sanitized = sanitizeProperties(event, properties);
  const environmentId = explicitEnvironmentId ?? readEnvironmentId();
  // A queued event may flush to a different host. Only attach a pair for its immediate recipient.
  const replaySession =
    environmentId !== null && transport !== null ? currentReplaySession(environmentId) : null;
  const input: TelemetryTrackInput = {
    event,
    ...(sanitized ? { properties: sanitized } : {}),
    ...(replaySession ? { replaySession } : {}),
  };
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

/** A closed `{ source, errorCategory }` pair from the Desktop main process; nothing to classify. */
export function trackDesktopProcessExit(exit: DesktopProcessExit): void {
  trackDesktopEvent("desktop.error", { source: exit.source, errorCategory: exit.errorCategory });
}

function reportDesktopError(
  source: string,
  errorCategory: string,
  errorName: string,
  extra?: Omit<ClientTelemetryProperties, "source" | "errorCategory" | "errorName">,
  explicitEnvironmentId?: EnvironmentId | null,
): void {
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

export function trackDesktopError(
  source: string,
  error: unknown,
  extra?: Omit<ClientTelemetryProperties, "source" | "errorCategory" | "errorName">,
  explicitEnvironmentId?: EnvironmentId | null,
): void {
  reportDesktopError(
    source,
    windowErrorCategory(
      error instanceof Error && typeof error.message === "string"
        ? error.message
        : typeof error === "string"
          ? error
          : "",
      error,
    ),
    safeErrorName(error),
    extra,
    explicitEnvironmentId,
  );
}

function windowErrorCategory(message: string, error: unknown): string {
  const text = message.toLowerCase();
  if (error === null || error === undefined) {
    // Browsers hide the details of errors from other origins behind this exact message.
    if (text.trim() === "script error." || text.trim() === "script error") {
      return "cross_origin_script";
    }
  }
  if (text.includes("resizeobserver loop")) return "resize_observer";
  if (isChunkLoadError(error) || isChunkLoadMessage(message)) return "chunk_load";
  if (error instanceof Error && error.name === "QuotaExceededError") return "storage_quota";
  return classifyErrorCategory(error ?? message);
}

type LoadFailureTarget = { tagName?: unknown; src?: unknown; href?: unknown; rel?: unknown };

/** Only the app's own scripts and stylesheets; the URL is checked and dropped, never reported. */
function appAssetLoadFailure(target: unknown, origin: string | undefined): string | null {
  if (typeof target !== "object" || target === null || origin === undefined) return null;
  const { tagName, src, href, rel } = target as LoadFailureTarget;
  const tag = typeof tagName === "string" ? tagName.toUpperCase() : "";
  let kind: string | null = null;
  let url: unknown = null;
  if (tag === "SCRIPT") {
    kind = "script_load_error";
    url = src;
  } else if (
    tag === "LINK" &&
    typeof rel === "string" &&
    rel.toLowerCase().split(/\s+/).includes("stylesheet")
  ) {
    kind = "stylesheet_load_error";
    url = href;
  }
  if (kind === null || typeof url !== "string") return null;
  try {
    // Custom schemes have an opaque `origin`, so compare scheme and host directly.
    const base = new URL(origin);
    const resolved = new URL(url, base);
    return resolved.protocol === base.protocol && resolved.host === base.host ? kind : null;
  } catch {
    return null;
  }
}

/**
 * Reports a window `error` event (listen in the capture phase to also see asset load failures).
 * Only closed category and error-name values leave this function.
 */
export function trackWindowError(
  event: ErrorEvent,
  origin: string | undefined = globalThis.location?.href,
  explicitEnvironmentId?: EnvironmentId | null,
): void {
  const assetFailure = appAssetLoadFailure(event.target, origin);
  if (assetFailure !== null) {
    reportDesktopError(
      "window_error",
      "asset_load",
      assetFailure,
      undefined,
      explicitEnvironmentId,
    );
    return;
  }
  // A load failure of anything else (images, other origins) carries no ErrorEvent payload.
  if (typeof event.target === "object" && event.target !== null && "tagName" in event.target) {
    return;
  }
  const message = typeof event.message === "string" ? event.message : "";
  reportDesktopError(
    "window_error",
    windowErrorCategory(message, event.error),
    event.error instanceof Error ? safeErrorName(event.error) : "error_event",
    undefined,
    explicitEnvironmentId,
  );
}
