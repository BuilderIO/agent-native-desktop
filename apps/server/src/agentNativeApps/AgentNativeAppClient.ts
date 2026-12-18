import * as Schema from "effect/Schema";
import * as Effect from "effect/Effect";
import * as Random from "effect/Random";
import { redactTurnGrant } from "./turnGrantRedaction.ts";

type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

export interface AgentNativeAppConnection {
  readonly mcpUrl: string;
  readonly headers: Readonly<Record<string, string>>;
}

export interface DeviceAuthorization {
  readonly deviceCode: string;
  readonly verificationUrl: string;
  readonly intervalMs: number;
  readonly expiresInMs: number;
}

export type DevicePollResult =
  | { readonly status: "approved"; readonly connection: AgentNativeAppConnection }
  | { readonly status: "pending" }
  | { readonly status: "expired" | "consumed" | "not_found" }
  | { readonly status: "failed"; readonly message: string };

export interface AgentNativeAppTool {
  readonly name: string;
  readonly description?: string;
  readonly inputSchema?: unknown;
  readonly annotations?: {
    readonly readOnlyHint?: boolean;
    readonly destructiveHint?: boolean;
    readonly "agent-native/declaresApproval"?: boolean;
  };
  readonly _meta?: unknown;
}

export class AgentNativeAppError extends Schema.TaggedError<AgentNativeAppError>()(
  "AgentNativeAppError",
  {
    kind: Schema.Literals([
      "unauthorized",
      "forbidden",
      "unavailable",
      "protocol",
      "arguments_too_large",
    ]),
    message: Schema.String,
    outcomeUnknown: Schema.optional(Schema.Boolean),
  },
) {}

const isAgentNativeAppError = Schema.is(AgentNativeAppError);

const appError = (kind: AgentNativeAppError["kind"], message: string) =>
  new AgentNativeAppError({ kind, message });

// One round trip to an app: short enough that a stalled app cannot outlive the caller's budget.
export const REQUEST_TIMEOUT_MS = 10_000;
const TOOL_CALL_TIMEOUT_MS = 30_000;
const isSmokeLoopbackUrl = (raw: string) => {
  if (process.env.AGENT_NATIVE_DESKTOP_SMOKE !== "1") return true;
  try {
    const url = new URL(raw);
    return (
      (url.protocol === "http:" || url.protocol === "ws:") &&
      ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname)
    );
  } catch {
    return false;
  }
};
const refuseLiveSmokeUrl = (url: string) => {
  if (!isSmokeLoopbackUrl(url))
    throw appError("forbidden", "Desktop smoke permits loopback app calls only.");
};

/**
 * A stalled or refused app must say what happened in words a person can read. Node's own abort
 * message ("The operation was aborted due to timeout") names neither the app nor the wait, and the
 * agent turned that into "temporary error" for Steve (M5), so the wait is spelled out here.
 */
export function unreachableMessage(cause: unknown, timeoutMs = REQUEST_TIMEOUT_MS): string {
  const name =
    typeof cause === "object" && cause !== null && "name" in cause ? String(cause.name) : "";
  if (name === "TimeoutError") return `The app did not answer within ${timeoutMs / 1000}s.`;
  if (name === "AbortError")
    return `The request to the app was cancelled after ${timeoutMs / 1000}s.`;
  if (cause instanceof Error && cause.message.length > 0) return cause.message;
  return "The app could not be reached.";
}
const MCP_PROTOCOL_VERSION = "2025-06-18";

/** The edge that fronts every Labs app; a 403 from it is the platform, not the app answering. */
const LABS_EDGE_HOST = "labs.agent-native.com";
/** The standing rule (11/4): a platform 403 is transient, so retry it a bounded number of times. */
const LABS_EDGE_RETRIES = 4;
const LABS_EDGE_BLOCKED_MESSAGE =
  "The Labs edge temporarily blocked the request (HTTP 403). Try again in a moment.";

/** Netlify's own page: no app build header, so it is the platform, never an app refusal. */
export function isLabsEdgeBlock(url: string, status: number, headers: Headers): boolean {
  if (status !== 403) return false;
  let host: string;
  try {
    host = new URL(url).hostname;
  } catch {
    return false;
  }
  if (host !== LABS_EDGE_HOST) return false;
  if (headers.has("x-agent-native-build-sha")) return false;
  if (headers.get("server")?.toLowerCase() !== "netlify") return false;
  return headers.get("content-type")?.toLowerCase().includes("text/html") === true;
}

export function mcpUrlFor(appUrl: string): string {
  const url = new URL(appUrl);
  url.pathname = `${url.pathname.replace(/\/+$/, "")}/mcp`;
  url.search = "";
  url.hash = "";
  return url.toString();
}

async function readJson(response: Response): Promise<unknown> {
  const text = await response.text();
  if (!text.trim()) return null;
  const contentType = response.headers.get("content-type") ?? "";
  if (contentType.includes("text/event-stream")) {
    // Streamable HTTP may answer one request as SSE; the JSON-RPC reply is the last data frame.
    const frames = text
      .split(/\r?\n/)
      .filter((line) => line.startsWith("data:"))
      .map((line) => line.slice(5).trim())
      .filter(Boolean);
    const last = frames.at(-1);
    if (last === undefined) throw appError("protocol", "Empty event stream.");
    return JSON.parse(last);
  }
  return JSON.parse(text);
}

export async function startDeviceAuthorization(
  mcpUrl: string,
  fetchImpl: FetchLike = fetch,
): Promise<DeviceAuthorization> {
  refuseLiveSmokeUrl(mcpUrl);
  const response = await fetchImpl(`${mcpUrl}/connect/device/start`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    // Without the full catalog an app exposes only its generic connector tools, none of its own actions.
    body: JSON.stringify({ client: "Agent-Native desktop", purpose: "agent", fullCatalog: true }),
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    ...(process.env.AGENT_NATIVE_DESKTOP_SMOKE === "1" ? { redirect: "error" as const } : {}),
  });
  if (!response.ok)
    throw appError("unavailable", `The app refused to start sign-in (HTTP ${response.status}).`);
  const body = (await readJson(response)) as {
    device_code?: unknown;
    verification_uri_complete?: unknown;
    interval?: unknown;
    expires_in?: unknown;
  } | null;
  if (typeof body?.device_code !== "string" || typeof body.verification_uri_complete !== "string")
    throw appError("protocol", "The app's sign-in response was malformed.");
  const verification = new URL(body.verification_uri_complete);
  if (verification.origin !== new URL(mcpUrl).origin)
    throw appError("protocol", "The app sent a sign-in page on another origin.");
  return {
    deviceCode: body.device_code,
    verificationUrl: verification.toString(),
    intervalMs: Math.max(1, typeof body.interval === "number" ? body.interval : 2) * 1000,
    expiresInMs: (typeof body.expires_in === "number" ? body.expires_in : 600) * 1000,
  };
}

export async function pollDeviceAuthorization(
  mcpUrl: string,
  deviceCode: string,
  fetchImpl: FetchLike = fetch,
): Promise<DevicePollResult> {
  refuseLiveSmokeUrl(mcpUrl);
  const response = await fetchImpl(`${mcpUrl}/connect/device/poll`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ device_code: deviceCode }),
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    ...(process.env.AGENT_NATIVE_DESKTOP_SMOKE === "1" ? { redirect: "error" as const } : {}),
  });
  const body = (await readJson(response).catch(() => null)) as {
    status?: unknown;
    token?: unknown;
    mcpServerEntry?: { headers?: unknown };
    error?: unknown;
  } | null;
  const status = body?.status;
  if (status === "pending") return { status };
  if (status === "expired" || status === "consumed" || status === "not_found") return { status };
  if (status !== "approved")
    return {
      status: "failed",
      message:
        typeof body?.error === "string" ? body.error : `Sign-in failed (HTTP ${response.status}).`,
    };
  if (typeof body?.token === "string" && body.token.length > 0)
    return {
      status: "approved",
      connection: { mcpUrl, headers: { Authorization: `Bearer ${body.token}` } },
    };
  // A local app without a signing secret approves by owner header instead of a token.
  const entryHeaders = body?.mcpServerEntry?.headers;
  if (entryHeaders && typeof entryHeaders === "object") {
    const headers = Object.fromEntries(
      Object.entries(entryHeaders).filter(
        (entry): entry is [string, string] => typeof entry[1] === "string",
      ),
    );
    if (Object.keys(headers).length > 0)
      return { status: "approved", connection: { mcpUrl, headers } };
  }
  return { status: "failed", message: "The app approved sign-in but sent no credential." };
}

let nextRequestId = 1;

async function validateGrant(
  validate: () => Promise<boolean>,
  signal: AbortSignal,
): Promise<boolean> {
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(500)]);
  if (deadline.aborted) return false;
  return new Promise<boolean>((resolve) => {
    const finish = (valid: boolean) => {
      deadline.removeEventListener("abort", abort);
      resolve(valid);
    };
    const abort = () => finish(false);
    deadline.addEventListener("abort", abort, { once: true });
    Promise.resolve().then(validate).then(finish, abort);
  });
}

async function rpc(
  connection: AgentNativeAppConnection,
  method: string,
  params: unknown,
  fetchImpl: FetchLike,
  callerSignal?: AbortSignal,
  timeoutMs = REQUEST_TIMEOUT_MS,
  turnGrant?: string,
  validateTurnGrant?: () => Promise<boolean>,
): Promise<unknown> {
  refuseLiveSmokeUrl(connection.mcpUrl);
  const deadline = AbortSignal.timeout(timeoutMs);
  const signal = callerSignal === undefined ? deadline : AbortSignal.any([deadline, callerSignal]);
  const body = JSON.stringify({ jsonrpc: "2.0", id: nextRequestId++, method, params });
  const transportError = (cause: unknown, requestSent = true) =>
    isAgentNativeAppError(cause)
      ? new AgentNativeAppError({
          kind: cause.kind,
          message: String(redactTurnGrant(cause.message, turnGrant)),
          ...(cause.outcomeUnknown === undefined ? {} : { outcomeUnknown: cause.outcomeUnknown }),
        })
      : new AgentNativeAppError({
          kind: "unavailable",
          message: String(redactTurnGrant(unreachableMessage(cause, timeoutMs), turnGrant)),
          outcomeUnknown: requestSent && !callerSignal?.aborted && !(cause instanceof SyntaxError),
        });
  let response: Response;
  // Once the edge has blocked us, a request that dies on the deadline is still the edge's fault,
  // not the app's: without this a retry interrupted mid-flight reports "the app did not answer".
  let blockedByEdge = false;
  for (let retries = 0; ; retries++) {
    if (signal.aborted) throw transportError(signal.reason, false);
    try {
      const granted =
        method === "tools/call" &&
        turnGrant !== undefined &&
        validateTurnGrant !== undefined &&
        (await validateGrant(validateTurnGrant, signal));
      if (signal.aborted) throw transportError(signal.reason, false);
      response = await fetchImpl(connection.mcpUrl, {
        method: "POST",
        headers: {
          ...connection.headers,
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
          "mcp-protocol-version": MCP_PROTOCOL_VERSION,
          ...(granted ? { "x-agent-native-turn-grant": turnGrant } : {}),
        },
        body,
        signal,
        ...(process.env.AGENT_NATIVE_DESKTOP_SMOKE === "1" ||
        granted ||
        connection.headers["x-agent-native-browser-tab"]
          ? { redirect: "error" }
          : {}),
      });
    } catch (error) {
      const failure = transportError(error);
      if (blockedByEdge && !callerSignal?.aborted)
        throw new AgentNativeAppError({ ...failure, message: LABS_EDGE_BLOCKED_MESSAGE });
      throw failure;
    }
    if (signal.aborted) throw transportError(signal.reason);
    if (!isLabsEdgeBlock(connection.mcpUrl, response.status, response.headers)) break;
    blockedByEdge = true;
    // Release the page body before waiting; the next attempt opens its own connection.
    await response.body?.cancel().catch(() => undefined);
    if (retries >= LABS_EDGE_RETRIES) throw appError("unavailable", LABS_EDGE_BLOCKED_MESSAGE);
    try {
      await Effect.runPromise(
        Effect.gen(function* () {
          const delayMs = yield* Random.nextIntBetween(1000, 3000);
          yield* Effect.sleep(delayMs);
        }),
        { signal },
      );
    } catch (error) {
      if (callerSignal?.aborted) throw error;
      throw appError("unavailable", LABS_EDGE_BLOCKED_MESSAGE);
    }
  }
  if (response.status === 401)
    throw appError("unauthorized", "The app's sign-in expired or was revoked.");
  if (response.status === 403) throw appError("forbidden", "The app denied access (HTTP 403).");
  if (!response.ok)
    throw new AgentNativeAppError({
      kind: "unavailable",
      message: `The app returned HTTP ${response.status}.`,
      ...(method === "tools/call" && response.status >= 500 ? { outcomeUnknown: true } : {}),
    });
  const reply = redactTurnGrant(
    await readJson(response).catch((error: unknown) => {
      const failure = transportError(error);
      if (method === "tools/call")
        throw new AgentNativeAppError({
          kind: failure.kind,
          message: failure.message,
          outcomeUnknown: true,
        });
      throw failure;
    }),
    turnGrant,
  ) as {
    result?: unknown;
    error?: { message?: unknown };
  } | null;
  if (reply?.error)
    throw appError(
      "protocol",
      typeof reply.error.message === "string" ? reply.error.message : "The app returned an error.",
    );
  if (
    reply === null ||
    typeof reply !== "object" ||
    !("result" in reply) ||
    (method === "tools/call" &&
      (reply.result === null || typeof reply.result !== "object" || Array.isArray(reply.result)))
  )
    throw new AgentNativeAppError({
      kind: "protocol",
      message: "The app returned no result.",
      ...(method === "tools/call" ? { outcomeUnknown: true } : {}),
    });
  return reply.result;
}

export async function describeApp(
  connection: AgentNativeAppConnection,
  fetchImpl: FetchLike = fetch,
  signal?: AbortSignal,
): Promise<{ readonly instructions: string; readonly tools: ReadonlyArray<AgentNativeAppTool> }> {
  const initialized = (await rpc(
    connection,
    "initialize",
    {
      protocolVersion: MCP_PROTOCOL_VERSION,
      capabilities: {},
      clientInfo: { name: "Agent-Native desktop", version: "1" },
    },
    fetchImpl,
    signal,
  )) as { instructions?: unknown } | null;
  const listed = (await rpc(connection, "tools/list", {}, fetchImpl, signal)) as {
    tools?: unknown;
  } | null;
  if (!Array.isArray(listed?.tools)) throw appError("protocol", "The app listed no tools.");
  return {
    instructions: typeof initialized?.instructions === "string" ? initialized.instructions : "",
    tools: listed.tools.filter(
      (tool): tool is AgentNativeAppTool =>
        typeof tool === "object" && tool !== null && typeof tool.name === "string",
    ),
  };
}

/** An app's request for the person to approve one action before it runs. */
export interface AppActionApproval {
  readonly url: string;
  readonly actionName: string;
  readonly expiresAt?: number;
}

export interface AppToolCallResult {
  readonly isError: boolean;
  readonly text: string;
  readonly structured?: unknown;
  readonly approval?: AppActionApproval;
}

// The marker an Agent-Native app sets on a call it held for the person's review.
const APPROVAL_REVIEW_META = "agent-native/approvalReview";

function approvalFromMeta(meta: unknown, mcpUrl: string): AppActionApproval | undefined {
  if (typeof meta !== "object" || meta === null) return undefined;
  const review = (meta as Record<string, unknown>)[APPROVAL_REVIEW_META];
  if (typeof review !== "object" || review === null) return undefined;
  const { url, actionName, expiresAt } = review as {
    url?: unknown;
    actionName?: unknown;
    expiresAt?: unknown;
  };
  if (typeof url !== "string" || typeof actionName !== "string") return undefined;
  try {
    // An approval page on another site is not this app's to ask for.
    if (new URL(url).origin !== new URL(mcpUrl).origin) return undefined;
  } catch {
    return undefined;
  }
  return {
    url,
    actionName,
    ...(typeof expiresAt === "number" && Number.isFinite(expiresAt) ? { expiresAt } : {}),
  };
}

export async function callAppTool(
  connection: AgentNativeAppConnection,
  name: string,
  args: unknown,
  fetchImpl: FetchLike = fetch,
  signal?: AbortSignal,
  turnGrant?: string,
  validateTurnGrant?: () => Promise<boolean>,
): Promise<AppToolCallResult> {
  const result = (await rpc(
    connection,
    "tools/call",
    { name, arguments: args ?? {} },
    fetchImpl,
    signal,
    TOOL_CALL_TIMEOUT_MS,
    turnGrant,
    validateTurnGrant,
  )) as {
    content?: unknown;
    isError?: unknown;
    structuredContent?: unknown;
    _meta?: unknown;
  } | null;
  const approval = approvalFromMeta(result?._meta, connection.mcpUrl);
  const text = Array.isArray(result?.content)
    ? result.content
        .map((part: { type?: unknown; text?: unknown }) =>
          part?.type === "text" && typeof part.text === "string" ? part.text : "",
        )
        .filter(Boolean)
        .join("\n")
    : "";
  return {
    isError: result?.isError === true,
    text,
    ...(result?.structuredContent === undefined ? {} : { structured: result.structuredContent }),
    ...(approval === undefined ? {} : { approval }),
  };
}

/** First sentence, so a catalog of every tool stays small enough to read in one call. */
export function summarizeDescription(description: string | undefined): string {
  const text = (description ?? "").replace(/\s+/g, " ").trim();
  const end = text.search(/[.!?](\s|$)/);
  const sentence = end === -1 ? text : text.slice(0, end + 1);
  return sentence.length > 240 ? `${sentence.slice(0, 237)}...` : sentence;
}
