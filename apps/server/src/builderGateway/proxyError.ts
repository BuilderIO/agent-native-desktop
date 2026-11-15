/**
 * Anthropic-shaped errors for the Builder gateway proxy.
 *
 * Every failure the proxy can see (gateway HTTP error, mid-stream error stop,
 * transport failure) becomes one of these, so a client never receives an empty
 * success it cannot tell apart from a model that said nothing.
 */

export type AnthropicErrorType =
  | "invalid_request_error"
  | "authentication_error"
  | "billing_error"
  | "permission_error"
  | "not_found_error"
  | "request_too_large"
  | "rate_limit_error"
  | "api_error"
  | "overloaded_error";

const STATUS_BY_TYPE: Record<AnthropicErrorType, number> = {
  invalid_request_error: 400,
  authentication_error: 401,
  billing_error: 402,
  permission_error: 403,
  not_found_error: 404,
  request_too_large: 413,
  rate_limit_error: 429,
  api_error: 500,
  overloaded_error: 529,
};

export interface AnthropicErrorPayload {
  readonly type: AnthropicErrorType;
  readonly message: string;
  /** Builder gateway code (for example `gateway_not_enabled`), so callers can branch without parsing prose. */
  readonly code?: string;
}

// @effect-diagnostics-next-line extendsNativeError:off - thrown and caught inside the raw Node HTTP proxy; never in an Effect failure channel.
export class BuilderProxyError extends Error {
  readonly errorType: AnthropicErrorType;
  readonly status: number;
  readonly code: string | undefined;
  readonly requestId: string | undefined;
  readonly retryAfter: string | undefined;

  constructor(input: {
    readonly type: AnthropicErrorType;
    readonly message: string;
    readonly status?: number;
    readonly code?: string;
    readonly requestId?: string;
    readonly retryAfter?: string;
  }) {
    super(input.message);
    this.name = "BuilderProxyError";
    this.errorType = input.type;
    this.status = input.status ?? STATUS_BY_TYPE[input.type];
    this.code = input.code;
    this.requestId = input.requestId;
    this.retryAfter = input.retryAfter;
  }

  toPayload(): AnthropicErrorPayload {
    return {
      type: this.errorType,
      message: this.message,
      ...(this.code ? { code: this.code } : {}),
    };
  }

  toBody(): Record<string, unknown> {
    return anthropicErrorBody(this.toPayload(), this.requestId);
  }
}

export function anthropicErrorBody(
  error: AnthropicErrorPayload,
  requestId?: string,
): Record<string, unknown> {
  return {
    type: "error",
    error: { ...error },
    ...(requestId ? { request_id: requestId } : {}),
  };
}

const MAX_UPSTREAM_TEXT = 240;

function readableUpstreamText(raw: string): string {
  const text = raw.trim();
  if (/<html[\s>]|<body[\s>]|<head[\s>]/i.test(text)) {
    const stripped = text
      .replace(/<(script|style)[\s\S]*?<\/\1>/gi, " ")
      .replace(/<[^>]+>/g, " ")
      .replace(/\s+/g, " ")
      .trim();
    return stripped.slice(0, MAX_UPSTREAM_TEXT);
  }
  return text.slice(0, MAX_UPSTREAM_TEXT);
}

const BUILDER_RECONNECT_MESSAGE = "Builder authentication failed. Sign in to Builder.io again.";

/** Maps a non-2xx gateway response (before any stream bytes) onto a typed error. */
export function errorFromGatewayHttp(input: {
  readonly status: number;
  readonly bodyText: string;
  readonly retryAfter?: string | null;
}): BuilderProxyError {
  let code: string | undefined;
  let message: string | undefined;
  try {
    const parsed: unknown = JSON.parse(input.bodyText);
    if (parsed !== null && typeof parsed === "object") {
      const record = parsed as Record<string, unknown>;
      if (typeof record.code === "string") code = record.code;
      if (typeof record.message === "string") message = record.message;
    }
  } catch {
    // Not JSON (HTML error page, empty body): the readable text below stands in for the message.
  }
  const retryAfter = input.retryAfter ?? undefined;
  const detail = message ?? (readableUpstreamText(input.bodyText) || undefined);
  const { status } = input;

  if (code === "gateway_not_enabled") {
    return new BuilderProxyError({
      type: "permission_error",
      status: 403,
      code,
      message: detail ?? "Your organization is not enabled for the Builder LLM gateway.",
    });
  }
  if (status === 401 || code === "unauthorized") {
    return new BuilderProxyError({
      type: "authentication_error",
      status: 401,
      code: code ?? "unauthorized",
      message: BUILDER_RECONNECT_MESSAGE,
    });
  }
  if (status === 402 || (code !== undefined && code.startsWith("credits-limit"))) {
    return new BuilderProxyError({
      type: "billing_error",
      status: 402,
      code: code ?? "credits_limit",
      message: detail ?? "Builder AI credits limit reached.",
    });
  }
  if (status === 403) {
    return new BuilderProxyError({
      type: "permission_error",
      status: 403,
      code: code ?? "forbidden",
      message: detail ?? "Builder gateway refused this request.",
    });
  }
  if (code === "unknown_model") {
    return new BuilderProxyError({
      type: "invalid_request_error",
      status: 400,
      code,
      message: detail ?? "Builder gateway does not know that model.",
    });
  }
  if (status === 404) {
    return new BuilderProxyError({
      type: "not_found_error",
      status,
      code: code ?? "not_found",
      message: detail ?? "Builder gateway endpoint not found.",
    });
  }
  if (status === 413) {
    return new BuilderProxyError({
      type: "request_too_large",
      status,
      code: code ?? "request_too_large",
      message: detail ?? "Request exceeded the Builder gateway size limit.",
    });
  }
  if (status === 429 || code === "too_many_concurrent_requests") {
    return new BuilderProxyError({
      type: "rate_limit_error",
      status: 429,
      code: code ?? "rate_limited",
      message: detail ?? "Builder gateway rate limit reached.",
      ...(retryAfter ? { retryAfter } : {}),
    });
  }
  if (status >= 400 && status < 500) {
    return new BuilderProxyError({
      type: "invalid_request_error",
      status,
      code: code ?? `http_${status}`,
      message: detail ?? `Builder gateway rejected the request (${status}).`,
    });
  }
  return new BuilderProxyError({
    type: status === 529 || status === 503 ? "overloaded_error" : "api_error",
    status: status >= 500 ? status : 502,
    code: code ?? `http_${status}`,
    message: detail ?? `Builder gateway returned ${status}.`,
    ...(retryAfter ? { retryAfter } : {}),
  });
}

const TRANSIENT_PATTERN =
  /overloaded|rate.?limit|too many requests|\b(?:429|502|503|504|529)\b|temporarily unavailable|timeout|socket hang up|connection reset/i;

/** Maps a terminal `stop` event whose reason is an error onto a typed error. */
export function errorFromGatewayStop(event: {
  readonly reason: string;
  readonly error?: unknown;
  readonly message?: unknown;
  readonly errorCode?: unknown;
  readonly code?: unknown;
  readonly requestId?: unknown;
}): BuilderProxyError {
  const requestId = typeof event.requestId === "string" ? event.requestId : undefined;
  const rawMessage =
    typeof event.error === "string" && event.error.length > 0
      ? event.error
      : typeof event.message === "string" && event.message.length > 0
        ? event.message
        : undefined;
  const code =
    typeof event.errorCode === "string"
      ? event.errorCode
      : typeof event.code === "string"
        ? event.code
        : undefined;

  if (event.reason === "rate_limited") {
    return new BuilderProxyError({
      type: "rate_limit_error",
      code: code ?? "rate_limited",
      message: `rate_limit exceeded: ${rawMessage ?? "upstream provider rate limited"}`,
      ...(requestId ? { requestId } : {}),
    });
  }
  if (event.reason === "invalid_request") {
    return new BuilderProxyError({
      type: "invalid_request_error",
      code: code ?? "invalid_request",
      message: rawMessage ?? "Builder gateway rejected the request as malformed.",
      ...(requestId ? { requestId } : {}),
    });
  }
  const message = rawMessage ?? "Builder gateway error (no detail)";
  if (code !== undefined && code.startsWith("credits-limit")) {
    return new BuilderProxyError({
      type: "billing_error",
      code,
      message,
      ...(requestId ? { requestId } : {}),
    });
  }
  return new BuilderProxyError({
    type: TRANSIENT_PATTERN.test(message) ? "overloaded_error" : "api_error",
    code: code ?? "builder_gateway_error",
    message,
    ...(requestId ? { requestId } : {}),
  });
}
