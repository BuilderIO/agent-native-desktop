// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-date -- A loopback HTTP server for external harnesses; it serves requests outside the Effect runtime.
/**
 * Loopback Anthropic-Messages proxy in front of the Builder LLM gateway, for harnesses
 * that speak that API (pi, Claude Code via ANTHROPIC_BASE_URL). 127.0.0.1 only, random
 * port, per-session bearer; the Builder token is only ever the gateway Authorization header.
 */
import * as NodeCrypto from "node:crypto";
import * as NodeHttp from "node:http";
import type * as NodeNet from "node:net";

import {
  DEFAULT_BUILDER_GATEWAY_BASE_URL,
  fetchBuilderGatewayModels,
  toAnthropicModelList,
  type BuilderGatewayModel,
} from "./models.ts";
import { anthropicErrorBody, BuilderProxyError, errorFromGatewayHttp } from "./proxyError.ts";
import { translateAnthropicRequest } from "./requestTranslation.ts";
import {
  foldAnthropicEvents,
  readJsonlLines,
  serializeSseEvent,
  translateGatewayLines,
  type AnthropicStreamEvent,
  type GatewayUsageReport,
} from "./streamTranslation.ts";

const MAX_REQUEST_BYTES = 32 * 1024 * 1024;
const MODEL_CATALOG_TTL_MS = 60_000;

type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

export interface BuilderGatewayProxyOptions {
  /** Gateway base URL ending in `/agent-native/gateway/v1`. */
  readonly gatewayBaseUrl?: string;
  /**
   * Read on every request so a refreshed token takes effect without restarting the proxy.
   * Returns undefined when the user is not signed in to Builder.
   */
  readonly getBuilderToken: () => string | undefined | Promise<string | undefined>;
  /** Overrides the generated per-session bearer (tests). */
  readonly bearer?: string;
  readonly fetch?: FetchLike;
  readonly onUsage?: (usage: GatewayUsageReport & { readonly model: string }) => void;
}

export interface BuilderGatewayProxy {
  /** `http://127.0.0.1:<port>`: the base URL for an Anthropic SDK or `ANTHROPIC_BASE_URL`. */
  readonly baseUrl: string;
  readonly port: number;
  /** The per-session secret a client sends as `x-api-key` or `Authorization: Bearer`. */
  readonly bearer: string;
  readonly close: () => Promise<void>;
}

const generateProxyBearer = (): string => `bgp_${NodeCrypto.randomBytes(32).toString("base64url")}`;

const digest = (value: string): Buffer => NodeCrypto.createHash("sha256").update(value).digest();

const bearersMatch = (provided: string, expected: string): boolean =>
  NodeCrypto.timingSafeEqual(digest(provided), digest(expected));

function presentedCredential(request: NodeHttp.IncomingMessage): string | undefined {
  const apiKey = request.headers["x-api-key"];
  if (typeof apiKey === "string" && apiKey.length > 0) return apiKey;
  const authorization = request.headers.authorization;
  if (typeof authorization === "string") {
    const match = /^Bearer\s+(.+)$/i.exec(authorization);
    if (match?.[1]) return match[1].trim();
  }
  return undefined;
}

async function readJsonBody(request: NodeHttp.IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of request) {
    const buffer = chunk as Buffer;
    total += buffer.length;
    if (total > MAX_REQUEST_BYTES) {
      throw new BuilderProxyError({
        type: "request_too_large",
        code: "request_too_large",
        message: "Request exceeded the 32 MiB limit.",
      });
    }
    chunks.push(buffer);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    throw new BuilderProxyError({
      type: "invalid_request_error",
      code: "invalid_json",
      message: "Request body is not valid JSON.",
    });
  }
}

function sendError(response: NodeHttp.ServerResponse, error: BuilderProxyError, requestId: string) {
  if (response.headersSent) {
    response.destroy();
    return;
  }
  response.writeHead(error.status, {
    "content-type": "application/json",
    "request-id": requestId,
    ...(error.retryAfter ? { "retry-after": error.retryAfter } : {}),
  });
  response.end(JSON.stringify(anthropicErrorBody(error.toPayload(), error.requestId ?? requestId)));
}

function sendJson(
  response: NodeHttp.ServerResponse,
  status: number,
  body: unknown,
  requestId: string,
) {
  response.writeHead(status, { "content-type": "application/json", "request-id": requestId });
  response.end(JSON.stringify(body));
}

async function writeChunk(response: NodeHttp.ServerResponse, chunk: string): Promise<boolean> {
  if (response.destroyed) return false;
  if (response.write(chunk)) return true;
  await new Promise<void>((resolve) => {
    const done = () => {
      response.off("drain", done);
      response.off("close", done);
      resolve();
    };
    response.on("drain", done);
    response.on("close", done);
  });
  return !response.destroyed;
}

export async function startBuilderGatewayProxy(
  options: BuilderGatewayProxyOptions,
): Promise<BuilderGatewayProxy> {
  const gatewayBaseUrl = (options.gatewayBaseUrl ?? DEFAULT_BUILDER_GATEWAY_BASE_URL).replace(
    /\/+$/,
    "",
  );
  const doFetch: FetchLike = options.fetch ?? fetch;
  const bearer = options.bearer ?? generateProxyBearer();
  const inFlight = new Set<AbortController>();
  let allowedHosts = new Set<string>();
  let catalog: { models: ReadonlyArray<BuilderGatewayModel>; fetchedAt: number } | undefined;

  const loadModels = async (signal: AbortSignal): Promise<ReadonlyArray<BuilderGatewayModel>> => {
    if (catalog && Date.now() - catalog.fetchedAt < MODEL_CATALOG_TTL_MS) return catalog.models;
    const models = await fetchBuilderGatewayModels({ gatewayBaseUrl, fetch: doFetch, signal });
    catalog = { models, fetchedAt: Date.now() };
    return models;
  };

  const handleMessages = async (
    request: NodeHttp.IncomingMessage,
    response: NodeHttp.ServerResponse,
    requestId: string,
    abort: AbortController,
  ): Promise<void> => {
    const translated = translateAnthropicRequest(await readJsonBody(request));
    const token = (await options.getBuilderToken())?.trim();
    if (!token) {
      throw new BuilderProxyError({
        type: "authentication_error",
        code: "builder_not_signed_in",
        message: "Sign in to Builder.io to use the Builder gateway.",
      });
    }

    let upstream: Response;
    try {
      upstream = await doFetch(`${gatewayBaseUrl}/messages`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${token}`,
          "x-client-name": "agent-native-desktop",
        },
        body: JSON.stringify(translated.gatewayBody),
        signal: abort.signal,
      });
    } catch (cause) {
      if (abort.signal.aborted) return;
      throw new BuilderProxyError({
        type: "api_error",
        status: 502,
        code: "builder_gateway_unreachable",
        message: `Could not reach the Builder gateway: ${cause instanceof Error ? cause.message : "network error"}`,
      });
    }

    if (!upstream.ok) {
      const bodyText = await upstream.text().catch(() => "");
      throw errorFromGatewayHttp({
        status: upstream.status,
        bodyText,
        retryAfter: upstream.headers.get("retry-after"),
      });
    }
    if ((upstream.headers.get("content-type") ?? "").includes("text/html") || !upstream.body) {
      const bodyText = upstream.body ? await upstream.text().catch(() => "") : "";
      throw errorFromGatewayHttp({ status: 502, bodyText });
    }

    const events = translateGatewayLines(
      readJsonlLines(upstream.body as unknown as AsyncIterable<Uint8Array>),
      {
        model: translated.model,
        messageId: `msg_${NodeCrypto.randomUUID().replaceAll("-", "")}`,
        toClientToolName: translated.toolNames.toClient,
        onUsage: (usage) => options.onUsage?.({ ...usage, model: translated.model }),
      },
    )[Symbol.asyncIterator]();

    // Hold the 200 until the gateway proves the request was accepted: a rejection
    // before any content must reach the client as an HTTP error it can retry on.
    const prelude: AnthropicStreamEvent[] = [];
    let committed = false;
    while (!committed) {
      const next = await events.next();
      if (next.done) break;
      if (next.value.type === "error") {
        throw new BuilderProxyError({
          type: next.value.error.type,
          message: next.value.error.message,
          ...(next.value.error.code ? { code: next.value.error.code } : {}),
          ...(next.value.request_id ? { requestId: next.value.request_id } : {}),
        });
      }
      prelude.push(next.value);
      committed = next.value.type !== "message_start";
    }

    if (!translated.stream) {
      const all = [...prelude];
      for (let next = await events.next(); !next.done; next = await events.next()) {
        all.push(next.value);
      }
      sendJson(response, 200, foldAnthropicEvents(all), requestId);
      return;
    }

    response.writeHead(200, {
      "content-type": "text/event-stream",
      "cache-control": "no-cache",
      connection: "keep-alive",
      "request-id": requestId,
    });
    for (const event of prelude) {
      if (!(await writeChunk(response, serializeSseEvent(event)))) return;
    }
    for (let next = await events.next(); !next.done; next = await events.next()) {
      if (!(await writeChunk(response, serializeSseEvent(next.value)))) return;
    }
    response.end();
  };

  const server = NodeHttp.createServer((request, response) => {
    const requestId = `req_bgp_${NodeCrypto.randomUUID().replaceAll("-", "")}`;
    const abort = new AbortController();
    inFlight.add(abort);
    response.on("close", () => {
      if (!response.writableFinished) abort.abort();
      inFlight.delete(abort);
    });

    void (async () => {
      try {
        const host = request.headers.host;
        if (host === undefined || !allowedHosts.has(host.toLowerCase())) {
          throw new BuilderProxyError({
            type: "permission_error",
            code: "forbidden_host",
            message: "Requests must address the proxy by its loopback address.",
          });
        }
        if (request.headers.origin !== undefined) {
          throw new BuilderProxyError({
            type: "permission_error",
            code: "forbidden_origin",
            message: "Browser requests are not accepted.",
          });
        }
        const credential = presentedCredential(request);
        if (credential === undefined || !bearersMatch(credential, bearer)) {
          throw new BuilderProxyError({
            type: "authentication_error",
            code: "invalid_proxy_bearer",
            message: "Missing or invalid proxy credential.",
          });
        }

        const url = new URL(request.url ?? "/", "http://127.0.0.1");
        const path = url.pathname.replace(/\/+$/, "");
        if (path === "/v1/messages") {
          if (request.method !== "POST") {
            throw new BuilderProxyError({
              type: "invalid_request_error",
              status: 405,
              message: "Use POST /v1/messages.",
            });
          }
          await handleMessages(request, response, requestId, abort);
          return;
        }
        if (path === "/v1/models" && request.method === "GET") {
          sendJson(response, 200, toAnthropicModelList(await loadModels(abort.signal)), requestId);
          return;
        }
        const modelMatch = /^\/v1\/models\/(.+)$/.exec(path);
        if (modelMatch?.[1] && request.method === "GET") {
          const id = decodeURIComponent(modelMatch[1]);
          const model = (await loadModels(abort.signal)).find((candidate) => candidate.id === id);
          if (model === undefined) {
            throw new BuilderProxyError({
              type: "not_found_error",
              code: "unknown_model",
              message: `Unknown model "${id}".`,
            });
          }
          sendJson(response, 200, toAnthropicModelList([model]).data[0], requestId);
          return;
        }
        throw new BuilderProxyError({
          type: "not_found_error",
          code: "not_found",
          message: `No such endpoint: ${request.method ?? "GET"} ${path}`,
        });
      } catch (cause) {
        if (abort.signal.aborted) return;
        sendError(
          response,
          cause instanceof BuilderProxyError
            ? cause
            : new BuilderProxyError({
                type: "api_error",
                code: "builder_proxy_internal_error",
                message: cause instanceof Error ? cause.message : "Internal proxy error.",
              }),
          requestId,
        );
      }
    })();
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      server.off("error", reject);
      resolve();
    });
  });
  const { port } = server.address() as NodeNet.AddressInfo;
  allowedHosts = new Set([`127.0.0.1:${port}`, `localhost:${port}`]);

  return {
    baseUrl: `http://127.0.0.1:${port}`,
    port,
    bearer,
    close: () =>
      new Promise<void>((resolve) => {
        for (const controller of inFlight) controller.abort();
        server.close(() => resolve());
        server.closeAllConnections();
      }),
  };
}
