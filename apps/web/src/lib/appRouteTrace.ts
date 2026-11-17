// @effect-diagnostics globalTimers:off - Frame timing marks a paint for the trace; it is not an Effect program.
import type { AppRouteRecord } from "@agent-native/shell";
import * as Effect from "effect/Effect";

import { runtime } from "./runtime";

interface TurnTrace {
  readonly threadKey: string;
  readonly startedAt: number;
  /** Assistant text already in the thread at send, so the first new character is the first token. */
  readonly assistantCharsAtSend: number;
  feedbackMs?: number;
  firstTokenMs?: number;
  route?: AppRouteRecord;
}

const traces = new Map<string, TurnTrace>();

const now = () => performance.now();
const round = (value: number) => Math.round(value * 10) / 10;

function emit(trace: TurnTrace): void {
  traces.delete(trace.threadKey);
  const { route } = trace;
  // One span per turn in the client trace; the server logs `app_routing.*` lines for the same thread.
  void runtime.runFork(
    Effect.void.pipe(
      Effect.withSpan("web.appRouting.turn", {
        attributes: {
          "app_routing.thread_key": trace.threadKey,
          "app_routing.send_to_feedback_ms": trace.feedbackMs ?? -1,
          "app_routing.send_to_first_token_ms": trace.firstTokenMs ?? -1,
          "app_routing.route": route?.route ?? "unrouted",
          "app_routing.route_outcome": route?.outcome ?? "not_attempted",
          "app_routing.route_latency_ms": route === undefined ? -1 : round(route.latencyMs),
          "app_routing.route_cached": route?.cached ?? false,
          "app_routing.route_disposition": route?.disposition.kind ?? "none",
          "app_routing.keyword_app": route?.keywordApp ?? "none",
        },
      }),
    ),
  );
}

function flushIfComplete(trace: TurnTrace): void {
  if (trace.firstTokenMs !== undefined && trace.route !== undefined) emit(trace);
}

export function beginTurnTrace(threadKey: string, startedAt: number, assistantChars: number): void {
  // A turn that never streamed leaves a partial trace; report it as it stands.
  const previous = traces.get(threadKey);
  if (previous !== undefined) emit(previous);
  traces.set(threadKey, {
    threadKey,
    startedAt,
    assistantCharsAtSend: assistantChars,
  });
}

/** The send shows as sent: the first frame painted after the message was queued. */
export function markTurnFeedback(threadKey: string): void {
  const trace = traces.get(threadKey);
  if (trace === undefined || trace.feedbackMs !== undefined) return;
  requestAnimationFrame(() => {
    if (trace.feedbackMs === undefined) trace.feedbackMs = round(now() - trace.startedAt);
  });
}

export function markTurnRoute(threadKey: string, record: AppRouteRecord): void {
  const trace = traces.get(threadKey);
  if (trace === undefined) return;
  trace.route = record;
  flushIfComplete(trace);
}

/** Called with the assistant text now in the thread; the first growth after send is the first token. */
export function markTurnAssistantText(threadKey: string, assistantChars: number): void {
  const trace = traces.get(threadKey);
  if (
    trace === undefined ||
    trace.firstTokenMs !== undefined ||
    assistantChars <= trace.assistantCharsAtSend
  )
    return;
  trace.firstTokenMs = round(now() - trace.startedAt);
  flushIfComplete(trace);
}

export const assistantTextLength = (
  messages: ReadonlyArray<{ readonly role: string; readonly text: string }>,
): number =>
  messages.reduce(
    (total, message) => total + (message.role === "assistant" ? message.text.length : 0),
    0,
  );
