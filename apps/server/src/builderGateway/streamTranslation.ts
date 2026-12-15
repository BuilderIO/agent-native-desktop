/**
 * Builder gateway JSONL -> Anthropic stream events. Only the terminal `tool-call` is
 * dispatchable; `tool-call-delta` events are kept just to recover a call whose
 * terminal event never arrived.
 */
import {
  BuilderProxyError,
  errorFromGatewayStop,
  type AnthropicErrorPayload,
} from "./proxyError.ts";

export interface AnthropicUsage {
  input_tokens: number;
  output_tokens: number;
  cache_creation_input_tokens: number;
  cache_read_input_tokens: number;
}

export type AnthropicContentBlockStart =
  | { type: "text"; text: string }
  | { type: "thinking"; thinking: string; signature: string }
  | { type: "tool_use"; id: string; name: string; input: Record<string, never> };

export type AnthropicContentDelta =
  | { type: "text_delta"; text: string }
  | { type: "thinking_delta"; thinking: string }
  | { type: "input_json_delta"; partial_json: string };

export type AnthropicStreamEvent =
  | {
      type: "message_start";
      message: {
        id: string;
        type: "message";
        role: "assistant";
        model: string;
        content: [];
        stop_reason: null;
        stop_sequence: null;
        usage: AnthropicUsage;
      };
    }
  | { type: "content_block_start"; index: number; content_block: AnthropicContentBlockStart }
  | { type: "content_block_delta"; index: number; delta: AnthropicContentDelta }
  | { type: "content_block_stop"; index: number }
  | {
      type: "message_delta";
      delta: { stop_reason: string; stop_sequence: null };
      usage: AnthropicUsage;
    }
  | { type: "message_stop" }
  | { type: "ping" }
  | { type: "error"; error: AnthropicErrorPayload; request_id?: string };

export interface GatewayUsageReport {
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly cacheReadTokens: number;
  readonly cacheWriteTokens: number;
  readonly creditsUsed: number | undefined;
  readonly requestId: string | undefined;
}

export interface StreamTranslationOptions {
  readonly model: string;
  readonly messageId: string;
  readonly toClientToolName: (name: string) => string;
  /** Called once per stream that reaches a clean stop, with the gateway's usage and credits. */
  readonly onUsage?: (usage: GatewayUsageReport) => void;
}

const STOP_REASONS = new Set(["end_turn", "tool_use", "max_tokens", "stop_sequence"]);

const emptyUsage = (): AnthropicUsage => ({
  input_tokens: 0,
  output_tokens: 0,
  cache_creation_input_tokens: 0,
  cache_read_input_tokens: 0,
});

const asNumber = (value: unknown): number =>
  typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : 0;

const errorEvent = (error: BuilderProxyError): AnthropicStreamEvent => ({
  type: "error",
  error: error.toPayload(),
  ...(error.requestId ? { request_id: error.requestId } : {}),
});

const protocolError = (message: string, code: string): AnthropicStreamEvent =>
  errorEvent(new BuilderProxyError({ type: "api_error", code, message }));

type OpenBlock = { index: number; kind: "text" | "thinking" };

interface PendingToolCall {
  readonly name: string;
  args: string;
}

/** Splits a byte stream into non-empty JSONL lines. */
export async function* readJsonlLines(
  chunks: AsyncIterable<Uint8Array | string>,
): AsyncGenerator<string> {
  const decoder = new TextDecoder();
  let buffer = "";
  for await (const chunk of chunks) {
    buffer += typeof chunk === "string" ? chunk : decoder.decode(chunk, { stream: true });
    let newline = buffer.indexOf("\n");
    while (newline !== -1) {
      const line = buffer.slice(0, newline).trim();
      buffer = buffer.slice(newline + 1);
      if (line) yield line;
      newline = buffer.indexOf("\n");
    }
  }
  buffer += decoder.decode();
  const tail = buffer.trim();
  if (tail) yield tail;
}

/**
 * Translates gateway JSONL lines into Anthropic stream events. Always ends with
 * either `message_stop` or a single `error` event, never with silence.
 */
export async function* translateGatewayLines(
  lines: AsyncIterable<string>,
  options: StreamTranslationOptions,
): AsyncGenerator<AnthropicStreamEvent> {
  yield {
    type: "message_start",
    message: {
      id: options.messageId,
      type: "message",
      role: "assistant",
      model: options.model,
      content: [],
      stop_reason: null,
      stop_sequence: null,
      usage: emptyUsage(),
    },
  };

  let nextIndex = 0;
  let open: OpenBlock | undefined;
  const deliveredTools = new Set<string>();
  let usage = emptyUsage();
  let gatewayInputTokens = 0;
  let credits: number | undefined;
  const pendingTools = new Map<string, PendingToolCall>();

  const closeOpen = function* (): Generator<AnthropicStreamEvent> {
    if (open === undefined) return;
    yield { type: "content_block_stop", index: open.index };
    open = undefined;
  };

  const openBlock = function* (kind: "text" | "thinking"): Generator<AnthropicStreamEvent> {
    if (open?.kind === kind) return;
    yield* closeOpen();
    const index = nextIndex++;
    open = { index, kind };
    yield {
      type: "content_block_start",
      index,
      content_block:
        kind === "text"
          ? { type: "text", text: "" }
          : { type: "thinking", thinking: "", signature: "" },
    };
  };

  const toolUse = function* (
    id: string,
    name: string,
    input: unknown,
  ): Generator<AnthropicStreamEvent> {
    yield* closeOpen();
    const index = nextIndex++;
    deliveredTools.add(id);
    yield {
      type: "content_block_start",
      index,
      content_block: { type: "tool_use", id, name: options.toClientToolName(name), input: {} },
    };
    yield {
      type: "content_block_delta",
      index,
      delta: { type: "input_json_delta", partial_json: JSON.stringify(input ?? {}) },
    };
    yield { type: "content_block_stop", index };
  };

  try {
    for await (const line of lines) {
      let event: Record<string, unknown>;
      try {
        const parsed: unknown = JSON.parse(line);
        if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
          throw new Error("not an object");
        }
        event = parsed as Record<string, unknown>;
      } catch {
        yield protocolError(
          `Builder gateway returned invalid JSONL: ${line.slice(0, 120)}`,
          "builder_gateway_invalid_jsonl",
        );
        return;
      }

      switch (event.type) {
        case "heartbeat":
          yield { type: "ping" };
          break;

        case "text-delta": {
          const text = typeof event.text === "string" ? event.text : "";
          if (text.length === 0) break;
          yield* openBlock("text");
          yield {
            type: "content_block_delta",
            index: open!.index,
            delta: { type: "text_delta", text },
          };
          break;
        }

        case "thinking-delta":
        case "reasoning-delta": {
          const thinking = typeof event.text === "string" ? event.text : "";
          if (thinking.length === 0) break;
          yield* openBlock("thinking");
          yield {
            type: "content_block_delta",
            index: open!.index,
            delta: { type: "thinking_delta", thinking },
          };
          break;
        }

        case "tool-call-delta": {
          if (typeof event.id !== "string" || typeof event.name !== "string") break;
          if (deliveredTools.has(event.id)) break;
          const pending = pendingTools.get(event.id) ?? {
            name: event.name,
            args: "",
          };
          const delta =
            typeof event.argsTextDelta === "string"
              ? event.argsTextDelta
              : typeof event.delta === "string"
                ? event.delta
                : "";
          pending.args += delta;
          pendingTools.set(event.id, pending);
          // Keeps idle timers on the client side alive while a long argument streams.
          yield { type: "ping" };
          break;
        }

        case "tool-call": {
          if (typeof event.id !== "string" || typeof event.name !== "string") {
            yield protocolError(
              "Builder gateway sent a tool-call without an id and name.",
              "builder_gateway_invalid_tool_call",
            );
            return;
          }
          if (deliveredTools.has(event.id)) break;
          pendingTools.delete(event.id);
          yield* toolUse(event.id, event.name, event.input);
          break;
        }

        case "usage": {
          if (
            event.creditsUsed !== undefined &&
            (typeof event.creditsUsed !== "number" ||
              !Number.isFinite(event.creditsUsed) ||
              event.creditsUsed < 0)
          ) {
            yield protocolError(
              "Builder gateway returned invalid credit usage.",
              "builder_gateway_error",
            );
            return;
          }
          const totalInput = asNumber(event.inputTokens);
          const cacheRead = asNumber(event.cacheInputTokens);
          // Builder gateway's cacheCreatedTokens is Anthropic's total cache_creation_input_tokens;
          // cacheCreated1hTokens is its 1h subset, not an additional count.
          const cacheWrite = Math.max(
            asNumber(event.cacheCreatedTokens),
            asNumber(event.cacheCreated1hTokens),
          );
          gatewayInputTokens = totalInput;
          // Builder gateway reports total inputTokens inclusive of cached tokens, whereas
          // Anthropic Messages usage.input_tokens counts non-cached input tokens only.
          const uncachedInput =
            totalInput >= cacheRead + cacheWrite ? totalInput - cacheRead - cacheWrite : totalInput;
          usage = {
            input_tokens: uncachedInput,
            output_tokens: asNumber(event.outputTokens),
            cache_read_input_tokens: cacheRead,
            cache_creation_input_tokens: cacheWrite,
          };
          credits = typeof event.creditsUsed === "number" ? event.creditsUsed : undefined;
          break;
        }

        case "stop": {
          const reason = typeof event.reason === "string" ? event.reason : "end_turn";
          if (!STOP_REASONS.has(reason)) {
            if (reason === "rate_limited" || reason === "invalid_request" || reason === "error") {
              yield* closeOpen();
              yield errorEvent(errorFromGatewayStop({ ...event, reason }));
              return;
            }
            yield* closeOpen();
            yield protocolError(
              `Builder gateway sent an unknown stop reason "${reason}".`,
              "builder_gateway_unknown_stop",
            );
            return;
          }

          // Validate the whole recovery batch before exposing any of its calls to a streaming client.
          const recovered: Array<{ id: string; name: string; input: object }> = [];
          for (const [id, pending] of pendingTools) {
            let input: unknown;
            try {
              input = JSON.parse(pending.args);
            } catch {
              input = undefined;
            }
            if (input === null || typeof input !== "object" || Array.isArray(input)) {
              yield* closeOpen();
              yield protocolError(
                `Builder gateway ended the stream with an incomplete tool call "${pending.name}".`,
                "builder_gateway_incomplete_tool_call",
              );
              return;
            }
            recovered.push({ id, name: pending.name, input });
          }
          for (const call of recovered) yield* toolUse(call.id, call.name, call.input);
          if (reason === "tool_use" && deliveredTools.size === 0) {
            yield* closeOpen();
            yield protocolError(
              "Builder gateway stopped for tool use without sending a tool call.",
              "builder_gateway_missing_tool_call",
            );
            return;
          }

          yield* closeOpen();
          yield {
            type: "message_delta",
            delta: { stop_reason: reason, stop_sequence: null },
            usage,
          };
          yield { type: "message_stop" };
          options.onUsage?.({
            inputTokens: gatewayInputTokens,
            outputTokens: usage.output_tokens,
            cacheReadTokens: usage.cache_read_input_tokens,
            cacheWriteTokens: usage.cache_creation_input_tokens,
            creditsUsed: credits,
            requestId: typeof event.requestId === "string" ? event.requestId : undefined,
          });
          return;
        }

        default:
          break;
      }
    }
  } catch (cause) {
    yield* closeOpen();
    yield protocolError(
      `Builder gateway stream was interrupted: ${cause instanceof Error ? cause.message : "unknown error"}`,
      "builder_gateway_stream_interrupted",
    );
    return;
  }

  yield* closeOpen();
  yield protocolError(
    "Builder gateway stream ended without a stop event.",
    "builder_gateway_stream_ended",
  );
}

export interface AnthropicMessage {
  id: string;
  type: "message";
  role: "assistant";
  model: string;
  content: Array<Record<string, unknown>>;
  stop_reason: string | null;
  stop_sequence: null;
  usage: AnthropicUsage;
}

/** Folds a complete event sequence into a non-streaming Message, or throws the stream's error. */
export function foldAnthropicEvents(events: ReadonlyArray<AnthropicStreamEvent>): AnthropicMessage {
  let message: AnthropicMessage | undefined;
  const partialJson = new Map<number, string>();
  for (const event of events) {
    switch (event.type) {
      case "message_start":
        message = { ...event.message, content: [] };
        break;
      case "content_block_start":
        message?.content.push({ ...event.content_block });
        break;
      case "content_block_delta": {
        const block = message?.content[event.index];
        if (!block) break;
        if (event.delta.type === "text_delta") {
          block.text = `${String(block.text ?? "")}${event.delta.text}`;
        } else if (event.delta.type === "thinking_delta") {
          block.thinking = `${String(block.thinking ?? "")}${event.delta.thinking}`;
        } else {
          partialJson.set(
            event.index,
            `${partialJson.get(event.index) ?? ""}${event.delta.partial_json}`,
          );
        }
        break;
      }
      case "content_block_stop": {
        const json = partialJson.get(event.index);
        const block = message?.content[event.index];
        if (json !== undefined && block) block.input = JSON.parse(json);
        break;
      }
      case "message_delta":
        if (message) {
          message.stop_reason = event.delta.stop_reason;
          message.usage = event.usage;
        }
        break;
      case "error":
        throw new BuilderProxyError({
          type: event.error.type,
          message: event.error.message,
          ...(event.error.code ? { code: event.error.code } : {}),
          ...(event.request_id ? { requestId: event.request_id } : {}),
        });
      case "message_stop":
      case "ping":
        break;
    }
  }
  if (!message || message.stop_reason === null) {
    throw new BuilderProxyError({
      type: "api_error",
      code: "builder_gateway_stream_ended",
      message: "Builder gateway stream ended without a stop event.",
    });
  }
  return message;
}

export function serializeSseEvent(event: AnthropicStreamEvent): string {
  return `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`;
}
