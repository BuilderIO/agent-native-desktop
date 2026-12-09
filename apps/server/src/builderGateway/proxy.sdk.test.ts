/**
 * Contract: the official Anthropic SDK, pointed at the proxy, consumes the stream the
 * way every Anthropic-Messages harness (pi, Claude Code) does.
 */
import Anthropic from "@anthropic-ai/sdk";
import { afterEach, beforeEach, describe, expect, it } from "vite-plus/test";

import {
  startFakeGateway,
  type FakeGateway,
  type FakeGatewayResponse,
} from "./fakeGateway.testkit.ts";
import { startBuilderGatewayProxy, type BuilderGatewayProxy } from "./proxy.ts";

let gateway: FakeGateway;
let proxy: BuilderGatewayProxy;
let reply: FakeGatewayResponse;
let client: Anthropic;

beforeEach(async () => {
  reply = { events: [] };
  gateway = await startFakeGateway(() => reply);
  proxy = await startBuilderGatewayProxy({
    gatewayBaseUrl: gateway.baseUrl,
    getBuilderToken: () => "builder-test-token-not-a-secret",
  });
  client = new Anthropic({ baseURL: proxy.baseUrl, apiKey: proxy.bearer, maxRetries: 0 });
});

afterEach(async () => {
  await proxy.close();
  await gateway.close();
});

const params = {
  model: "claude-sonnet-5-5",
  max_tokens: 512,
  messages: [{ role: "user" as const, content: "What is on my calendar?" }],
  tools: [
    {
      name: "list_events",
      description: "List events",
      input_schema: { type: "object" as const, properties: { from: { type: "string" } } },
    },
  ],
};

describe("@anthropic-ai/sdk against the proxy", () => {
  it("accumulates a streamed text + tool call into the final message", async () => {
    reply = {
      events: [
        { type: "thinking-delta", text: "Need the calendar." },
        { type: "text-delta", text: "Let me check" },
        { type: "text-delta", text: " your calendar." },
        { type: "tool-call-delta", id: "toolu_01", name: "list_events", argsTextDelta: '{"from":' },
        { type: "tool-call", id: "toolu_01", name: "list_events", input: { from: "2026-04-20" } },
        {
          type: "usage",
          inputTokens: 1240,
          outputTokens: 87,
          cacheInputTokens: 10,
          cacheCreatedTokens: 5,
          cacheCreated1hTokens: 2,
        },
        { type: "stop", reason: "tool_use", requestId: "req_abc123" },
      ],
    };
    const stream = client.messages.stream(params);
    const text: string[] = [];
    stream.on("text", (delta) => text.push(delta));
    const message = await stream.finalMessage();

    expect(text.join("")).toBe("Let me check your calendar.");
    expect(message.stop_reason).toBe("tool_use");
    expect(message.model).toBe("claude-sonnet-5-5");
    expect(message.content.map((block) => block.type)).toEqual(["thinking", "text", "tool_use"]);
    expect(message.content[2]).toMatchObject({
      type: "tool_use",
      id: "toolu_01",
      name: "list_events",
      input: { from: "2026-04-20" },
    });
    expect(message.usage).toMatchObject({
      input_tokens: 1225,
      output_tokens: 87,
      cache_read_input_tokens: 10,
      cache_creation_input_tokens: 5,
    });
  });

  it("returns a complete Message for a non-streaming create()", async () => {
    reply = {
      events: [
        { type: "text-delta", text: "Nothing today." },
        { type: "usage", inputTokens: 5, outputTokens: 3 },
        { type: "stop", reason: "end_turn", requestId: "r" },
      ],
    };
    const message = await client.messages.create(params);
    expect(message.content).toMatchObject([{ type: "text", text: "Nothing today." }]);
    expect(message.stop_reason).toBe("end_turn");
  });

  it("surfaces gateway_not_enabled as a typed PermissionDeniedError", async () => {
    reply = {
      status: 403,
      rawBody: JSON.stringify({
        code: "gateway_not_enabled",
        message: "Your organization is not enabled for the LLM gateway.",
      }),
    };
    const failure = await client.messages
      .stream(params)
      .finalMessage()
      .catch((cause: unknown) => cause);
    expect(failure).toBeInstanceOf(Anthropic.PermissionDeniedError);
    expect((failure as InstanceType<typeof Anthropic.APIError>).status).toBe(403);
    expect((failure as { error?: { error?: { code?: string } } }).error?.error?.code).toBe(
      "gateway_not_enabled",
    );
  });

  it("surfaces 401 and 429 with the SDK's own error classes", async () => {
    reply = { status: 401, rawBody: JSON.stringify({ code: "unauthorized", message: "no" }) };
    await expect(client.messages.create(params)).rejects.toBeInstanceOf(
      Anthropic.AuthenticationError,
    );
    reply = {
      status: 429,
      headers: { "retry-after": "3" },
      rawBody: JSON.stringify({ code: "too_many_concurrent_requests", message: "slow" }),
    };
    await expect(client.messages.create(params)).rejects.toBeInstanceOf(Anthropic.RateLimitError);
  });

  it("throws, rather than resolving, when the gateway fails after streaming began", async () => {
    reply = {
      events: [
        { type: "text-delta", text: "Partial" },
        { type: "stop", reason: "error", error: "upstream exploded", requestId: "r" },
      ],
    };
    await expect(client.messages.stream(params).finalMessage()).rejects.toThrow(
      /upstream exploded/,
    );
  });

  it("lists models through client.models", async () => {
    reply = {
      rawBody: JSON.stringify({
        models: [
          { publicId: "claude-haiku-5-5", label: "Claude Haiku 5.5", provider: "Anthropic" },
        ],
      }),
    };
    const page = await client.models.list();
    expect(page.data.map((model) => model.id)).toEqual(["claude-haiku-5-5"]);
  });
});
