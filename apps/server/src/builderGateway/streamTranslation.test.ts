import { describe, expect, it } from "vite-plus/test";

import {
  foldAnthropicEvents,
  readJsonlLines,
  serializeSseEvent,
  translateGatewayLines,
  type AnthropicStreamEvent,
  type GatewayUsageReport,
} from "./streamTranslation.ts";

async function* lines(values: ReadonlyArray<unknown>): AsyncGenerator<string> {
  for (const value of values) yield typeof value === "string" ? value : JSON.stringify(value);
}

async function collect(
  values: ReadonlyArray<unknown>,
  extra: { onUsage?: (usage: GatewayUsageReport) => void; failAfter?: boolean } = {},
): Promise<AnthropicStreamEvent[]> {
  const source = extra.failAfter
    ? (async function* () {
        yield* lines(values);
        throw new Error("socket closed");
      })()
    : lines(values);
  const events: AnthropicStreamEvent[] = [];
  for await (const event of translateGatewayLines(source, {
    model: "claude-sonnet-5-5",
    messageId: "msg_test",
    toClientToolName: (name) => (name === "tool_alias" ? "a_very_long_client_tool_name" : name),
    ...(extra.onUsage ? { onUsage: extra.onUsage } : {}),
  })) {
    events.push(event);
  }
  return events;
}

const START: AnthropicStreamEvent = {
  type: "message_start",
  message: {
    id: "msg_test",
    type: "message",
    role: "assistant",
    model: "claude-sonnet-5-5",
    content: [],
    stop_reason: null,
    stop_sequence: null,
    usage: {
      input_tokens: 0,
      output_tokens: 0,
      cache_creation_input_tokens: 0,
      cache_read_input_tokens: 0,
    },
  },
};

describe("translateGatewayLines", () => {
  it("streams text and reports usage on the closing message_delta", async () => {
    const reports: GatewayUsageReport[] = [];
    const events = await collect(
      [
        { type: "text-delta", text: "Hello" },
        { type: "text-delta", text: ", world" },
        {
          type: "usage",
          inputTokens: 12,
          outputTokens: 5,
          cacheInputTokens: 3,
          cacheCreatedTokens: 2,
          cacheCreated1hTokens: 1,
          creditsUsed: 0.25,
        },
        { type: "stop", reason: "end_turn", requestId: "req_1" },
      ],
      { onUsage: (usage) => reports.push(usage) },
    );
    expect(events).toEqual([
      START,
      {
        type: "content_block_start",
        index: 0,
        content_block: { type: "text", text: "" },
      },
      { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "Hello" } },
      { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: ", world" } },
      { type: "content_block_stop", index: 0 },
      {
        type: "message_delta",
        delta: { stop_reason: "end_turn", stop_sequence: null },
        usage: {
          input_tokens: 7,
          output_tokens: 5,
          cache_creation_input_tokens: 2,
          cache_read_input_tokens: 3,
        },
      },
      { type: "message_stop" },
    ]);
    expect(reports).toEqual([
      {
        inputTokens: 12,
        outputTokens: 5,
        cacheReadTokens: 3,
        cacheWriteTokens: 2,
        creditsUsed: 0.25,
        requestId: "req_1",
      },
    ]);
  });

  it("treats cacheCreated1hTokens as a subset of cacheCreatedTokens without double-counting", async () => {
    const reports: GatewayUsageReport[] = [];
    const events = await collect(
      [
        { type: "text-delta", text: "Ok" },
        {
          type: "usage",
          inputTokens: 100,
          outputTokens: 15,
          cacheInputTokens: 40,
          cacheCreatedTokens: 50,
          cacheCreated1hTokens: 20,
        },
        { type: "stop", reason: "end_turn", requestId: "req_1h" },
      ],
      { onUsage: (usage) => reports.push(usage) },
    );
    const delta = events.find((e) => e.type === "message_delta");
    expect(delta).toEqual({
      type: "message_delta",
      delta: { stop_reason: "end_turn", stop_sequence: null },
      usage: {
        input_tokens: 10,
        output_tokens: 15,
        cache_read_input_tokens: 40,
        cache_creation_input_tokens: 50,
      },
    });
    expect(reports).toEqual([
      {
        inputTokens: 100,
        outputTokens: 15,
        cacheReadTokens: 40,
        cacheWriteTokens: 50,
        creditsUsed: undefined,
        requestId: "req_1h",
      },
    ]);
  });

  it("subtracts cached input tokens so Anthropic-protocol clients do not double-count context", async () => {
    const reports: GatewayUsageReport[] = [];
    const events = await collect(
      [
        { type: "text-delta", text: "Done" },
        {
          type: "usage",
          inputTokens: 59738,
          outputTokens: 764,
          cacheInputTokens: 33318,
          cacheCreatedTokens: 26418,
          cacheCreated1hTokens: 0,
        },
        { type: "stop", reason: "end_turn", requestId: "req_cached" },
      ],
      { onUsage: (usage) => reports.push(usage) },
    );
    const delta = events.find((e) => e.type === "message_delta");
    expect(delta).toEqual({
      type: "message_delta",
      delta: { stop_reason: "end_turn", stop_sequence: null },
      usage: {
        input_tokens: 2,
        output_tokens: 764,
        cache_read_input_tokens: 33318,
        cache_creation_input_tokens: 26418,
      },
    });
    expect(reports[0]?.inputTokens).toBe(59738);
  });

  it("emits a tool_use block from the terminal tool-call, not from deltas", async () => {
    const events = await collect([
      { type: "text-delta", text: "Checking." },
      { type: "tool-call-delta", id: "toolu_1", name: "list_events", argsTextDelta: "" },
      { type: "tool-call-delta", id: "toolu_1", name: "list_events", argsTextDelta: '{"from":' },
      {
        type: "tool-call-delta",
        id: "toolu_1",
        name: "list_events",
        argsTextDelta: '"2026-04-20"}',
      },
      { type: "tool-call", id: "toolu_1", name: "list_events", input: { from: "2026-04-20" } },
      { type: "usage", inputTokens: 1240, outputTokens: 87 },
      { type: "stop", reason: "tool_use", requestId: "req_2" },
    ]);
    expect(events.map((event) => event.type)).toEqual([
      "message_start",
      "content_block_start",
      "content_block_delta",
      "ping",
      "ping",
      "ping",
      "content_block_stop",
      "content_block_start",
      "content_block_delta",
      "content_block_stop",
      "message_delta",
      "message_stop",
    ]);
    expect(events.slice(7, 10)).toEqual([
      {
        type: "content_block_start",
        index: 1,
        content_block: { type: "tool_use", id: "toolu_1", name: "list_events", input: {} },
      },
      {
        type: "content_block_delta",
        index: 1,
        delta: { type: "input_json_delta", partial_json: '{"from":"2026-04-20"}' },
      },
      { type: "content_block_stop", index: 1 },
    ]);
    expect(events[10]).toMatchObject({ delta: { stop_reason: "tool_use" } });
  });

  it("keeps thinking, text and parallel tool calls in separate indexed blocks", async () => {
    const events = await collect([
      { type: "thinking-delta", text: "Let me " },
      { type: "thinking-delta", text: "think." },
      { type: "text-delta", text: "Two lookups." },
      { type: "tool-call", id: "toolu_a", name: "tool_alias", input: { q: "a" } },
      { type: "tool-call", id: "toolu_b", name: "search", input: { q: "b" } },
      { type: "text-delta", text: "Waiting." },
      { type: "stop", reason: "tool_use", requestId: "req_3" },
    ]);
    const starts = events.flatMap((event) =>
      event.type === "content_block_start" ? [[event.index, event.content_block]] : [],
    );
    expect(starts).toEqual([
      [0, { type: "thinking", thinking: "", signature: "" }],
      [1, { type: "text", text: "" }],
      [2, { type: "tool_use", id: "toolu_a", name: "a_very_long_client_tool_name", input: {} }],
      [3, { type: "tool_use", id: "toolu_b", name: "search", input: {} }],
      [4, { type: "text", text: "" }],
    ]);
    const stops = events.flatMap((event) =>
      event.type === "content_block_stop" ? [event.index] : [],
    );
    expect(stops).toEqual([0, 1, 2, 3, 4]);
    expect(foldAnthropicEvents(events).content).toEqual([
      { type: "thinking", thinking: "Let me think.", signature: "" },
      { type: "text", text: "Two lookups." },
      { type: "tool_use", id: "toolu_a", name: "a_very_long_client_tool_name", input: { q: "a" } },
      { type: "tool_use", id: "toolu_b", name: "search", input: { q: "b" } },
      { type: "text", text: "Waiting." },
    ]);
  });

  it("maps every non-error stop reason", async () => {
    for (const reason of ["end_turn", "max_tokens", "stop_sequence"]) {
      const events = await collect([{ type: "stop", reason, requestId: "r" }]);
      expect(events.at(-2)).toMatchObject({
        type: "message_delta",
        delta: { stop_reason: reason },
      });
      expect(events.at(-1)).toEqual({ type: "message_stop" });
    }
  });

  it("turns heartbeats into pings", async () => {
    const events = await collect([
      { type: "heartbeat", requestId: "r", timestamp: 1 },
      { type: "stop", reason: "end_turn", requestId: "r" },
    ]);
    expect(events.map((event) => event.type)).toEqual([
      "message_start",
      "ping",
      "message_delta",
      "message_stop",
    ]);
  });

  describe("failures never look like an empty success", () => {
    it("reports an error stop after partial text and sends no message_stop", async () => {
      const events = await collect([
        { type: "text-delta", text: "Partial" },
        {
          type: "stop",
          reason: "error",
          error: "upstream provider returned 500",
          requestId: "req_9",
        },
      ]);
      expect(events.slice(-2)).toEqual([
        { type: "content_block_stop", index: 0 },
        {
          type: "error",
          error: {
            type: "api_error",
            message: "upstream provider returned 500",
            code: "builder_gateway_error",
          },
          request_id: "req_9",
        },
      ]);
      expect(events.some((event) => event.type === "message_stop")).toBe(false);
    });

    it("types rate limits, invalid requests and credit limits", async () => {
      const typeOf = async (event: Record<string, unknown>) => {
        const events = await collect([{ type: "stop", requestId: "r", ...event }]);
        const last = events.at(-1);
        return last?.type === "error" ? [last.error.type, last.error.code] : undefined;
      };
      expect(await typeOf({ reason: "rate_limited" })).toEqual([
        "rate_limit_error",
        "rate_limited",
      ]);
      expect(await typeOf({ reason: "invalid_request", error: "tool_use mismatch" })).toEqual([
        "invalid_request_error",
        "invalid_request",
      ]);
      expect(
        await typeOf({ reason: "error", error: "limit", errorCode: "credits-limit-daily" }),
      ).toEqual(["billing_error", "credits-limit-daily"]);
      expect(await typeOf({ reason: "error", error: "Overloaded, try later" })).toEqual([
        "overloaded_error",
        "builder_gateway_error",
      ]);
    });

    it("reports a stream that ends without a stop", async () => {
      const events = await collect([{ type: "text-delta", text: "cut off" }]);
      expect(events.at(-1)).toMatchObject({
        type: "error",
        error: { type: "api_error", code: "builder_gateway_stream_ended" },
      });
    });

    it("reports a transport failure mid-stream", async () => {
      const events = await collect([{ type: "text-delta", text: "cut off" }], { failAfter: true });
      expect(events.at(-1)).toMatchObject({
        type: "error",
        error: { code: "builder_gateway_stream_interrupted" },
      });
    });

    it("rejects a tool_use stop that carried no tool call", async () => {
      const events = await collect([{ type: "stop", reason: "tool_use", requestId: "r" }]);
      expect(events.at(-1)).toMatchObject({
        type: "error",
        error: { code: "builder_gateway_missing_tool_call" },
      });
    });

    it("rejects invalid JSONL and unknown stop reasons", async () => {
      expect((await collect(["not json"])).at(-1)).toMatchObject({
        error: { code: "builder_gateway_invalid_jsonl" },
      });
      expect((await collect([{ type: "stop", reason: "mystery" }])).at(-1)).toMatchObject({
        error: { code: "builder_gateway_unknown_stop" },
      });
    });
  });

  it("dispatches a terminal edit once even when a late delta or repeated terminal follows it", async () => {
    const edit = { type: "tool-call", id: "edit_1", name: "edit", input: { path: "a.ts" } };
    const events = await collect([
      edit,
      { type: "tool-call-delta", id: edit.id, name: edit.name, argsTextDelta: '{"path":' },
      edit,
      { ...edit, id: "edit_2" },
      { type: "tool-call-delta", id: "edit_2", name: edit.name, argsTextDelta: '{"path":' },
      { type: "stop", reason: "tool_use" },
    ]);
    expect(foldAnthropicEvents(events).content).toEqual([
      { type: "tool_use", id: edit.id, name: edit.name, input: edit.input },
      { type: "tool_use", id: "edit_2", name: edit.name, input: edit.input },
    ]);
  });

  it.each(["", "null", "[]", '"text"', '{"path":'])(
    "rejects incomplete edit arguments %j before recovering sibling calls",
    async (argsTextDelta) => {
      const events = await collect([
        { type: "tool-call-delta", id: "read_1", name: "read", argsTextDelta: '{"path":"a.ts"}' },
        { type: "tool-call-delta", id: "edit_1", name: "edit", argsTextDelta },
        { type: "stop", reason: "max_tokens" },
      ]);
      expect(events.at(-1)).toMatchObject({
        error: { code: "builder_gateway_incomplete_tool_call" },
      });
      expect(events.some((event) => event.type === "content_block_start")).toBe(false);
    },
  );

  it("keeps an explicit empty object for a no-argument tool", async () => {
    const events = await collect([
      { type: "tool-call-delta", id: "list_1", name: "list", argsTextDelta: "{}" },
      { type: "stop", reason: "tool_use" },
    ]);
    expect(foldAnthropicEvents(events).content).toEqual([
      { type: "tool_use", id: "list_1", name: "list", input: {} },
    ]);
  });

  describe("tool calls whose terminal event never arrived", () => {
    it("recovers one from complete streamed arguments", async () => {
      const events = await collect([
        { type: "tool-call-delta", id: "toolu_1", name: "read", argsTextDelta: '{"path":"a.ts"}' },
        { type: "stop", reason: "tool_use", requestId: "r" },
      ]);
      expect(foldAnthropicEvents(events).content).toEqual([
        { type: "tool_use", id: "toolu_1", name: "read", input: { path: "a.ts" } },
      ]);
    });

    it("refuses to invent input from truncated arguments", async () => {
      const events = await collect([
        { type: "tool-call-delta", id: "toolu_1", name: "read", argsTextDelta: '{"path":' },
        { type: "stop", reason: "tool_use", requestId: "r" },
      ]);
      expect(events.at(-1)).toMatchObject({
        error: { code: "builder_gateway_incomplete_tool_call" },
      });
      expect(events.some((event) => event.type === "content_block_start")).toBe(false);
    });
  });
});

describe("readJsonlLines", () => {
  it("reassembles lines split across chunks, including a multi-byte character", async () => {
    const payload = new TextEncoder().encode('{"a":"é"}\n{"b":2}');
    const chunks = (async function* () {
      yield payload.slice(0, 7);
      yield payload.slice(7, 9);
      yield payload.slice(9);
    })();
    const out: string[] = [];
    for await (const line of readJsonlLines(chunks)) out.push(line);
    expect(out).toEqual(['{"a":"é"}', '{"b":2}']);
  });
});

describe("serializeSseEvent", () => {
  it("writes the event name and JSON data", () => {
    expect(serializeSseEvent({ type: "message_stop" })).toBe(
      'event: message_stop\ndata: {"type":"message_stop"}\n\n',
    );
  });
});
