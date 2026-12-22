// oxlint-disable effecttsgo/global-fetch -- The tests are HTTP clients of the loopback proxy.
import { afterEach, beforeEach, describe, expect, it } from "vite-plus/test";

import {
  startFakeGateway,
  type FakeGateway,
  type FakeGatewayRequest,
  type FakeGatewayResponse,
} from "./fakeGateway.testkit.ts";
import { startBuilderGatewayProxy, type BuilderGatewayProxy } from "./proxy.ts";

const TOKEN = "builder-test-token-not-a-secret";
const CATALOG = {
  models: [
    { publicId: "claude-sonnet-5-5", label: "Claude Sonnet 5.5", provider: "Anthropic" },
    { publicId: "gpt-6-luna", label: "GPT 6 Luna", provider: "OpenAI" },
  ],
};

let gateway: FakeGateway;
let proxy: BuilderGatewayProxy;
let reply: (request: FakeGatewayRequest) => FakeGatewayResponse;
let token: string | undefined;
const usage: unknown[] = [];

beforeEach(async () => {
  token = TOKEN;
  usage.length = 0;
  reply = () => ({ events: [{ type: "stop", reason: "end_turn", requestId: "r" }] });
  gateway = await startFakeGateway((request) =>
    request.path.endsWith("/discover") ? { rawBody: JSON.stringify(CATALOG) } : reply(request),
  );
  proxy = await startBuilderGatewayProxy({
    gatewayBaseUrl: gateway.baseUrl,
    getBuilderToken: () => token,
    onUsage: (report) => usage.push(report),
  });
});

afterEach(async () => {
  await proxy.close();
  await gateway.close();
});

const post = (body: unknown, headers: Record<string, string> = {}, path = "/v1/messages") =>
  fetch(`${proxy.baseUrl}${path}`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-api-key": proxy.bearer, ...headers },
    body: JSON.stringify(body),
  });

const request = {
  model: "claude-sonnet-5-5",
  max_tokens: 256,
  messages: [{ role: "user", content: "hi" }],
};

const TEXT_STREAM: FakeGatewayResponse = {
  events: [
    { type: "text-delta", text: "Hello" },
    { type: "usage", inputTokens: 7, outputTokens: 2, creditsUsed: 0.5 },
    { type: "stop", reason: "end_turn", requestId: "req_1" },
  ],
};

describe("POST /v1/messages", () => {
  it("streams exact Anthropic SSE for a text reply", async () => {
    reply = () => TEXT_STREAM;
    const response = await post({ ...request, stream: true });
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("text/event-stream");
    const text = await response.text();
    const frames = text
      .trim()
      .split("\n\n")
      .map((frame) => frame.split("\n"));
    expect(frames.map(([event]) => event)).toEqual([
      "event: message_start",
      "event: content_block_start",
      "event: content_block_delta",
      "event: content_block_stop",
      "event: message_delta",
      "event: message_stop",
    ]);
    expect(JSON.parse((frames[4]?.[1] ?? "").replace("data: ", ""))).toEqual({
      type: "message_delta",
      delta: { stop_reason: "end_turn", stop_sequence: null },
      usage: {
        input_tokens: 7,
        output_tokens: 2,
        cache_creation_input_tokens: 0,
        cache_read_input_tokens: 0,
      },
    });
    expect(usage).toEqual([
      {
        model: "claude-sonnet-5-5",
        inputTokens: 7,
        outputTokens: 2,
        cacheReadTokens: 0,
        cacheWriteTokens: 0,
        creditsUsed: 0.5,
        requestId: "req_1",
      },
    ]);
  });

  it("returns a Message for a non-streaming request", async () => {
    reply = () => ({
      events: [
        { type: "text-delta", text: "Checking." },
        { type: "tool-call", id: "toolu_1", name: "read", input: { path: "a.ts" } },
        { type: "usage", inputTokens: 3, outputTokens: 4 },
        { type: "stop", reason: "tool_use", requestId: "r" },
      ],
    });
    const response = await post(request);
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      type: "message",
      role: "assistant",
      model: "claude-sonnet-5-5",
      stop_reason: "tool_use",
      content: [
        { type: "text", text: "Checking." },
        { type: "tool_use", id: "toolu_1", name: "read", input: { path: "a.ts" } },
      ],
      usage: { input_tokens: 3, output_tokens: 4 },
    });
  });

  it("sends the translated request and the Builder token to the gateway", async () => {
    reply = () => TEXT_STREAM;
    await (
      await post({
        ...request,
        stream: true,
        thinking: { type: "enabled", budget_tokens: 8192 },
        temperature: 1,
      })
    ).text();
    const [upstream] = gateway.requests;
    expect(upstream?.path).toBe("/agent-native/gateway/v1/messages");
    expect(upstream?.headers.authorization).toBe(`Bearer ${TOKEN}`);
    expect(upstream?.body).toEqual({
      model: "claude-sonnet-5-5",
      messages: [{ role: "user", content: "hi" }],
      max_tokens: 256,
      reasoning_effort: "medium",
    });
  });

  it("reads the Builder token on every request", async () => {
    reply = () => TEXT_STREAM;
    await (await post(request)).text();
    token = "refreshed-token";
    await (await post(request)).text();
    expect(gateway.requests.map((captured) => captured.headers.authorization)).toEqual([
      `Bearer ${TOKEN}`,
      "Bearer refreshed-token",
    ]);
  });

  it("accepts the proxy bearer as Authorization too and ignores ?beta=true", async () => {
    reply = () => TEXT_STREAM;
    const response = await fetch(`${proxy.baseUrl}/v1/messages?beta=true`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${proxy.bearer}` },
      body: JSON.stringify(request),
    });
    expect(response.status).toBe(200);
  });

  describe("errors", () => {
    const errorOf = async (response: Response) =>
      (await response.json()) as {
        type: string;
        error: { type: string; message: string; code?: string };
      };

    it("reports gateway_not_enabled as a permission error with the gateway code", async () => {
      reply = () => ({
        status: 403,
        rawBody: JSON.stringify({
          code: "gateway_not_enabled",
          message: "Your organization is not enabled for the LLM gateway.",
        }),
      });
      const response = await post({ ...request, stream: true });
      expect(response.status).toBe(403);
      expect(response.headers.get("content-type")).toBe("application/json");
      expect(await errorOf(response)).toMatchObject({
        type: "error",
        error: {
          type: "permission_error",
          code: "gateway_not_enabled",
          message: "Your organization is not enabled for the LLM gateway.",
        },
      });
    });

    it("reports a rejected token as an authentication error without echoing it", async () => {
      reply = () => ({
        status: 401,
        rawBody: JSON.stringify({ code: "unauthorized", message: `bad ${TOKEN}` }),
      });
      const response = await post(request);
      const text = await response.text();
      expect(response.status).toBe(401);
      expect(text).toContain("authentication_error");
      expect(text).not.toContain(TOKEN);
    });

    it("passes a 429 through with Retry-After", async () => {
      reply = () => ({
        status: 429,
        headers: { "retry-after": "7" },
        rawBody: JSON.stringify({ code: "too_many_concurrent_requests", message: "slow down" }),
      });
      const response = await post(request);
      expect(response.status).toBe(429);
      expect(response.headers.get("retry-after")).toBe("7");
      expect((await errorOf(response)).error.type).toBe("rate_limit_error");
    });

    it("maps credit limits, unknown models and html gateway pages", async () => {
      reply = () => ({
        status: 402,
        rawBody: JSON.stringify({ code: "credits-limit-daily", message: "Daily credits used up." }),
      });
      const credits = await post(request);
      expect([credits.status, (await errorOf(credits)).error.type]).toEqual([402, "billing_error"]);

      reply = () => ({
        status: 400,
        rawBody: JSON.stringify({ code: "unknown_model", message: "Unknown model: nope" }),
      });
      const unknown = await errorOf(await post({ ...request, model: "nope" }));
      expect(unknown.error).toMatchObject({ type: "invalid_request_error", code: "unknown_model" });

      reply = () => ({
        status: 502,
        headers: { "content-type": "text/html" },
        rawBody: "<html><body><h1>Bad gateway</h1></body></html>",
      });
      const html = await post(request);
      expect(html.status).toBe(502);
      expect((await errorOf(html)).error.message).toBe("Bad gateway");
    });

    it("returns an HTTP error, not an SSE stream, when the first gateway event is an error", async () => {
      reply = () => ({
        events: [{ type: "stop", reason: "rate_limited", requestId: "req_r" }],
      });
      const response = await post({ ...request, stream: true });
      expect(response.status).toBe(429);
      expect(response.headers.get("content-type")).toBe("application/json");
      expect((await errorOf(response)).error.type).toBe("rate_limit_error");
    });

    it("emits an SSE error event, not message_stop, when the stream fails after content", async () => {
      reply = () => ({
        events: [
          { type: "text-delta", text: "Partial" },
          { type: "stop", reason: "error", error: "upstream exploded", requestId: "r" },
        ],
      });
      const response = await post({ ...request, stream: true });
      expect(response.status).toBe(200);
      const text = await response.text();
      expect(text).toContain("event: error");
      expect(text).toContain("upstream exploded");
      expect(text).not.toContain("message_stop");
    });

    it("turns a mid-stream failure of a non-streaming request into an HTTP error", async () => {
      reply = () => ({
        events: [
          { type: "text-delta", text: "Partial" },
          { type: "stop", reason: "error", error: "upstream exploded", requestId: "r" },
        ],
      });
      const response = await post(request);
      expect(response.status).toBe(500);
      expect((await errorOf(response)).error).toMatchObject({
        type: "api_error",
        message: "upstream exploded",
      });
    });

    it("reports a stream cut short as an error", async () => {
      reply = () => ({ events: [{ type: "text-delta", text: "cut" }] });
      const text = await (await post({ ...request, stream: true })).text();
      expect(text).toContain("builder_gateway_stream_ended");
    });

    it("rejects a request when the user is not signed in to Builder, before calling the gateway", async () => {
      token = undefined;
      const response = await post(request);
      expect(response.status).toBe(401);
      expect((await errorOf(response)).error.code).toBe("builder_not_signed_in");
      expect(gateway.requests).toHaveLength(0);
    });

    it("reports an unreachable gateway", async () => {
      const dead = await startFakeGateway(() => ({}));
      const deadUrl = dead.baseUrl;
      await dead.close();
      const orphan = await startBuilderGatewayProxy({
        gatewayBaseUrl: deadUrl,
        getBuilderToken: () => TOKEN,
      });
      try {
        const response = await fetch(`${orphan.baseUrl}/v1/messages`, {
          method: "POST",
          headers: { "content-type": "application/json", "x-api-key": orphan.bearer },
          body: JSON.stringify(request),
        });
        expect(response.status).toBe(502);
        expect((await errorOf(response)).error.code).toBe("builder_gateway_unreachable");
      } finally {
        await orphan.close();
      }
    });

    it("rejects invalid request bodies before calling the gateway", async () => {
      const response = await post({ model: "claude-sonnet-5-5", messages: [] });
      expect(response.status).toBe(400);
      expect(gateway.requests).toHaveLength(0);
    });
  });

  it("hangs up on the gateway when the client disconnects mid-stream", async () => {
    reply = () => ({ events: [{ type: "text-delta", text: "slow" }], holdOpen: true });
    const controller = new AbortController();
    const response = await fetch(`${proxy.baseUrl}/v1/messages`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-api-key": proxy.bearer },
      body: JSON.stringify({ ...request, stream: true }),
      signal: controller.signal,
    });
    const reader = response.body!.getReader();
    await reader.read();
    controller.abort();
    await gateway.requests[0]!.clientClosed;
  });
});

describe("loopback guards", () => {
  it("binds to 127.0.0.1 on a random port", () => {
    expect(proxy.baseUrl).toBe(`http://127.0.0.1:${proxy.port}`);
    expect(proxy.port).toBeGreaterThan(0);
    expect(proxy.bearer).toMatch(/^bgp_[\w-]{43}$/);
  });

  it("requires the per-session bearer", async () => {
    for (const headers of [{ "x-api-key": "wrong" }, { "x-api-key": "", authorization: "" }]) {
      const response = await fetch(`${proxy.baseUrl}/v1/messages`, {
        method: "POST",
        headers: { "content-type": "application/json", ...headers },
        body: JSON.stringify(request),
      });
      expect(response.status).toBe(401);
    }
    const models = await fetch(`${proxy.baseUrl}/v1/models`);
    expect(models.status).toBe(401);
    expect(gateway.requests).toHaveLength(0);
  });

  it("refuses browser origins and foreign Host headers", async () => {
    const origin = await post(request, { origin: "https://evil.example" });
    expect(origin.status).toBe(403);
    const { request: rawRequest } = await import("node:http");
    const status = await new Promise<number>((resolve, reject) => {
      const outgoing = rawRequest(
        {
          host: "127.0.0.1",
          port: proxy.port,
          path: "/v1/models",
          headers: { host: "rebind.example", "x-api-key": proxy.bearer },
        },
        (incoming) => {
          incoming.resume();
          resolve(incoming.statusCode ?? 0);
        },
      );
      outgoing.on("error", reject);
      outgoing.end();
    });
    expect(status).toBe(403);
  });

  it("answers unknown paths and methods with typed errors", async () => {
    const missing = await post({}, {}, "/v1/unknown");
    expect(missing.status).toBe(404);
    expect(((await missing.json()) as { error: { type: string } }).error.type).toBe(
      "not_found_error",
    );
    const wrongMethod = await fetch(`${proxy.baseUrl}/v1/messages`, {
      headers: { "x-api-key": proxy.bearer },
    });
    expect(wrongMethod.status).toBe(405);
  });
});

describe("GET /v1/models", () => {
  const get = (path: string) =>
    fetch(`${proxy.baseUrl}${path}`, { headers: { "x-api-key": proxy.bearer } });

  it("lists the gateway catalog in Anthropic shape", async () => {
    const response = await get("/v1/models");
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      data: [
        {
          type: "model",
          id: "claude-sonnet-5-5",
          display_name: "Claude Sonnet 5.5",
          created_at: "1970-01-01T00:00:00Z",
        },
        {
          type: "model",
          id: "gpt-6-luna",
          display_name: "GPT 6 Luna",
          created_at: "1970-01-01T00:00:00Z",
        },
      ],
      has_more: false,
      first_id: "claude-sonnet-5-5",
      last_id: "gpt-6-luna",
    });
  });

  it("looks up one model and reports a missing one", async () => {
    expect((await (await get("/v1/models/gpt-6-luna")).json()) as { id: string }).toMatchObject({
      id: "gpt-6-luna",
    });
    expect((await get("/v1/models/nope")).status).toBe(404);
  });

  it("reports an unreadable catalog instead of an empty list", async () => {
    await proxy.close();
    await gateway.close();
    gateway = await startFakeGateway(() => ({ status: 500, rawBody: "boom" }));
    proxy = await startBuilderGatewayProxy({
      gatewayBaseUrl: gateway.baseUrl,
      getBuilderToken: () => TOKEN,
    });
    const response = await get("/v1/models");
    expect(response.status).toBe(502);
  });
});
