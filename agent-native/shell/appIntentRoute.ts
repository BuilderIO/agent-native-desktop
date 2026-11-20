// @effect-diagnostics globalDate:off - Explicit app routes use a fixed date to select only the app.
import type { AppIntentRouteResult } from "@t3tools/contracts";

import { classifyAppIntent, isAppsListRequest, keepsWorkspaceAppContext } from "./intentRouter";

export interface AppRouteRequest {
  readonly message: string;
  readonly openApp?: string;
  readonly previousTurn?: string | undefined;
}

export type AppRouteCall = (request: AppRouteRequest) => Promise<AppIntentRouteResult>;

/**
 * A route that could not run only because Dispatch is not connected carries its approval page.
 * Approving it with the person's own session and asking once more routes this same message.
 */
export function withDispatchApproval(
  call: AppRouteCall,
  approve: (approvalUrl: string) => Promise<boolean>,
): AppRouteCall {
  return async (request) => {
    const result = await call(request);
    if (result.status !== "not_configured" || result.approvalUrl === undefined) return result;
    const approved = await approve(result.approvalUrl).catch(() => false);
    return approved ? call(request) : result;
  };
}

export type RouteDisposition =
  | { readonly kind: "opened"; readonly app: string }
  | { readonly kind: "kept"; readonly app: string }
  | { readonly kind: "switched"; readonly from: string; readonly to: string }
  | { readonly kind: "chat_only" }
  | {
      readonly kind: "skipped";
      readonly reason: "not_configured" | "failed" | "unknown_app" | "stale";
    };

/** One line per send, for the trace: what the route said, what the pane did, how long it took. */
export interface AppRouteRecord {
  /** The routed app id, `none`, or `unrouted` when the route gave no answer. */
  readonly route: string;
  readonly outcome: "ok" | "not_configured" | "failed";
  readonly keywordApp: string | null;
  readonly disposition: RouteDisposition;
  readonly latencyMs: number;
  readonly cached?: boolean;
  readonly hostedLatencyMs?: number;
  readonly model?: string;
}

export function planRouteResult(
  result: AppIntentRouteResult,
  shownApp: string | null,
  keywordApp: string | null,
  installedApp: (app: string) => string | null,
): { readonly open: string | null; readonly disposition: RouteDisposition } {
  if (result.status !== "ok")
    return { open: null, disposition: { kind: "skipped", reason: result.status } };
  if (result.app === "none") return { open: null, disposition: { kind: "chat_only" } };
  const app = installedApp(result.app);
  if (app === null) return { open: null, disposition: { kind: "skipped", reason: "unknown_app" } };
  if (app === shownApp) return { open: null, disposition: { kind: "kept", app } };
  return {
    open: app,
    disposition:
      keywordApp === null
        ? { kind: "opened", app }
        : { kind: "switched", from: keywordApp, to: app },
  };
}

/**
 * Only explicit destinations override Dispatch; follow-ups keep the pane until the agent acts.
 * The app list belongs to no app.
 */
function localRoute(request: AppRouteRequest): string | null {
  if (isAppsListRequest(request.message)) return "none";
  const intent = classifyAppIntent(request.message, new Date(0), request.openApp);
  if (intent) return intent.appId;
  return keepsWorkspaceAppContext(request.message, request.openApp)
    ? (request.openApp ?? "none")
    : null;
}

export interface AppRouteRun {
  readonly request: AppRouteRequest;
  readonly call: AppRouteCall;
  readonly keywordApp: () => string | null;
  readonly shownApp: () => string | null;
  /** The installed app id a routed id names; Dispatch names Labs apps by catalog id (`content-2`). */
  readonly installedApp: (app: string) => string | null;
  /** False once the agent, the person or a newer send has changed the pane. */
  readonly isCurrent: () => boolean;
  readonly open: (app: string) => void;
  readonly now: () => number;
}

/**
 * Starts the hosted route in the same tick it is called and settles with a record. The call is
 * made before any await so the caller can start the agent turn without waiting for this.
 */
export function runAppIntentRoute(run: AppRouteRun): Promise<AppRouteRecord> {
  const started = run.now();
  const local = localRoute(run.request);
  let pending: Promise<AppIntentRouteResult>;
  try {
    let request = run.request;
    try {
      request = withPaneContext(run.request);
    } catch {}
    pending = run.call(request);
  } catch (cause) {
    pending = Promise.reject(cause);
  }
  return pending
    .catch((): AppIntentRouteResult => ({ status: "failed", reason: "route_call_rejected" }))
    .then((hosted) => {
      const result: AppIntentRouteResult = local === null ? hosted : { status: "ok", app: local };
      const latencyMs = run.now() - started;
      const keywordApp = run.keywordApp();
      const plan = planRouteResult(result, run.shownApp(), keywordApp, run.installedApp);
      const stale = plan.open !== null && !run.isCurrent();
      if (plan.open !== null && !stale) run.open(plan.open);
      return {
        route: result.status === "ok" ? result.app : "unrouted",
        outcome: result.status,
        keywordApp,
        disposition: stale ? { kind: "skipped", reason: "stale" } : plan.disposition,
        latencyMs,
        ...(result.status === "ok"
          ? {
              ...(result.cached === undefined ? {} : { cached: result.cached }),
              ...(result.latencyMs === undefined ? {} : { hostedLatencyMs: result.latencyMs }),
              ...(result.model === undefined ? {} : { model: result.model }),
            }
          : {}),
      } satisfies AppRouteRecord;
    });
}

const CONTEXT_LIMIT = 2000;
const MESSAGE_TEXT_LIMIT = 230;

function withPaneContext(request: AppRouteRequest): AppRouteRequest {
  if (typeof document === "undefined") return request;
  const guest = document.querySelector<HTMLElement & { getURL?: () => string }>(
    "[data-workspace-app]:not([inert]) webview",
  );
  try {
    const address = guest?.getURL?.();
    if (!address) return request;
    const url = new URL(address);
    const pane =
      `Current pane: ${request.openApp ?? "unknown"}; route: ${url.pathname}${url.search}${url.hash}`.slice(
        0,
        450,
      );
    return {
      ...request,
      previousTurn: [pane, request.previousTurn].filter(Boolean).join("\n").slice(0, CONTEXT_LIMIT),
    };
  } catch {
    return request;
  }
}

/** Three recent exchanges include intervening review turns without losing the referenced app. */
export function previousTurnText(
  messages: ReadonlyArray<{ readonly role: string; readonly text: string }>,
): string | undefined {
  const reply = messages.findLastIndex((message) => message.role === "assistant");
  if (reply < 0) return undefined;
  const turns: string[] = [];
  let end = reply + 1;
  while (end > 0 && turns.length < 3) {
    const ask = messages.slice(0, end).findLastIndex((message) => message.role === "user");
    const exchange = messages.slice(Math.max(ask, 0), end);
    const answer = exchange.findLast((message) => message.role === "assistant");
    const clip = (text: string) => text.trim().slice(0, MESSAGE_TEXT_LIMIT);
    const parts = [
      ...(ask < 0 ? [] : [`User: ${clip(messages[ask]!.text)}`]),
      ...(answer === undefined ? [] : [`Assistant: ${clip(answer.text)}`]),
    ];
    if (parts.length) turns.unshift(parts.join("\n"));
    end = ask;
  }
  return turns.length ? turns.join("\n").slice(0, 1500) : undefined;
}

/** A server that predates the route answers an unknown request tag; that is "not deployed", not a failure. */
export function routeResultFromTransportError(error: unknown): AppIntentRouteResult {
  const message = error instanceof Error ? error.message : typeof error === "string" ? error : "";
  return /Unknown request tag/i.test(message)
    ? { status: "not_configured", reason: "server_without_route" }
    : { status: "failed", reason: message.slice(0, 200) || "route_call_failed" };
}
