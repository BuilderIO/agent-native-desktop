import { describe, expect, it } from "vite-plus/test";

import { BuilderProxyError } from "./proxyError.ts";
import { translateAnthropicRequest } from "./requestTranslation.ts";

const base = {
  model: "claude-sonnet-5-5",
  max_tokens: 1024,
  messages: [{ role: "user", content: "hi" }],
};

const rejection = (body: unknown): BuilderProxyError => {
  try {
    translateAnthropicRequest(body);
  } catch (cause) {
    if (cause instanceof BuilderProxyError) return cause;
    throw cause;
  }
  throw new Error("expected the request to be rejected");
};

describe("translateAnthropicRequest", () => {
  it("passes model, messages, system, tools and stop sequences through and drops sampling", () => {
    const { gatewayBody, stream } = translateAnthropicRequest({
      ...base,
      stream: true,
      temperature: 0.2,
      top_p: 0.9,
      metadata: { user_id: "u" },
      system: [{ type: "text", text: "Be brief.", cache_control: { type: "ephemeral" } }],
      stop_sequences: ["STOP"],
      tools: [
        {
          name: "read",
          description: "Read a file",
          input_schema: { type: "object", properties: { path: { type: "string" } } },
          cache_control: { type: "ephemeral" },
        },
      ],
    });
    expect(stream).toBe(true);
    expect(gatewayBody).toEqual({
      model: "claude-sonnet-5-5",
      messages: [{ role: "user", content: "hi" }],
      system: [{ type: "text", text: "Be brief.", cache_control: { type: "ephemeral" } }],
      tools: [
        {
          name: "read",
          description: "Read a file",
          input_schema: { type: "object", properties: { path: { type: "string" } } },
          cache_control: { type: "ephemeral" },
        },
      ],
      max_tokens: 1024,
      stop_sequences: ["STOP"],
    });
  });

  describe("thinking", () => {
    const effortFor = (extra: Record<string, unknown>) =>
      translateAnthropicRequest({ ...base, ...extra }).gatewayBody.reasoning_effort;

    it("maps the budget ladder onto efforts", () => {
      const budget = (budget_tokens: number) =>
        effortFor({ thinking: { type: "enabled", budget_tokens } });
      expect([budget(1024), budget(2048), budget(8192), budget(16384)]).toEqual([
        "low",
        "low",
        "medium",
        "high",
      ]);
    });

    it("prefers an explicit output_config.effort and maps disabled to none", () => {
      expect(effortFor({ thinking: { type: "adaptive" }, output_config: { effort: "max" } })).toBe(
        "max",
      );
      expect(effortFor({ thinking: { type: "disabled" } })).toBe("none");
      expect(effortFor({})).toBeUndefined();
    });

    it("rejects an effort the gateway cannot take", () => {
      expect(rejection({ ...base, output_config: { effort: "warp" } }).message).toMatch(/warp/);
    });
  });

  describe("tool_choice", () => {
    const tools = [
      { name: "a", input_schema: { type: "object" } },
      { name: "b", input_schema: { type: "object" } },
    ];
    const choice = (tool_choice: unknown, toolList = tools) =>
      translateAnthropicRequest({ ...base, tools: toolList, tool_choice }).gatewayBody.tool_choice;

    it("maps auto, none and a named tool", () => {
      expect(choice({ type: "auto" })).toBe("auto");
      expect(choice({ type: "none" })).toBe("none");
      expect(choice({ type: "tool", name: "b" })).toEqual({ type: "tool", name: "b" });
    });

    it("forces a lone tool for `any` and falls back to auto otherwise", () => {
      expect(choice({ type: "any" }, tools.slice(0, 1))).toEqual({ type: "tool", name: "a" });
      expect(choice({ type: "any" })).toBe("auto");
    });

    it("sends no tool_choice without tools", () => {
      expect(
        translateAnthropicRequest({ ...base, tool_choice: { type: "auto" } }).gatewayBody,
      ).not.toHaveProperty("tool_choice");
    });
  });

  describe("history", () => {
    const history = {
      ...base,
      messages: [
        { role: "user", content: "list files" },
        {
          role: "assistant",
          content: [
            { type: "thinking", thinking: "hmm", signature: "" },
            { type: "text", text: "Looking." },
            { type: "tool_use", id: "toolu_1", name: "bash", input: { command: "ls" } },
          ],
        },
        {
          role: "user",
          content: [{ type: "tool_result", tool_use_id: "toolu_1", content: "a.ts\n" }],
        },
      ],
    };

    it("adds the originating tool name and input to tool results", () => {
      const { messages } = translateAnthropicRequest(history).gatewayBody as {
        messages: Array<{ content: unknown }>;
      };
      expect(messages[2]?.content).toEqual([
        {
          type: "tool_result",
          tool_use_id: "toolu_1",
          content: "a.ts\n",
          tool_name: "bash",
          tool_input: '{"command":"ls"}',
        },
      ]);
    });

    it("drops replayed thinking blocks and any message left empty", () => {
      const { messages } = translateAnthropicRequest({
        ...history,
        messages: [
          { role: "user", content: "hi" },
          { role: "assistant", content: [{ type: "thinking", thinking: "x", signature: "s" }] },
          { role: "user", content: "again" },
        ],
      }).gatewayBody as { messages: unknown[] };
      expect(messages).toEqual([
        { role: "user", content: "hi" },
        { role: "user", content: "again" },
      ]);
      const assistant = (
        translateAnthropicRequest(history).gatewayBody as {
          messages: Array<{ content: Array<{ type: string }> }>;
        }
      ).messages[1];
      expect(assistant?.content.map((block) => block.type)).toEqual(["text", "tool_use"]);
    });
  });

  describe("long tool names", () => {
    const longName = `mcp__${"x".repeat(80)}`;

    it("aliases them toward the gateway and back, consistently across tools, history and choice", () => {
      const { gatewayBody, toolNames } = translateAnthropicRequest({
        ...base,
        messages: [
          { role: "user", content: "go" },
          {
            role: "assistant",
            content: [{ type: "tool_use", id: "toolu_1", name: longName, input: {} }],
          },
        ],
        tools: [{ name: longName, input_schema: { type: "object" } }],
        tool_choice: { type: "tool", name: longName },
      });
      const alias = toolNames.toGateway(longName);
      expect(alias.length).toBeLessThanOrEqual(64);
      expect(toolNames.toClient(alias)).toBe(longName);
      expect(toolNames.toClient("short")).toBe("short");
      const body = gatewayBody as {
        tools: Array<{ name: string }>;
        tool_choice: { name: string };
        messages: Array<{ content: Array<{ name?: string }> }>;
      };
      expect(body.tools[0]?.name).toBe(alias);
      expect(body.tool_choice.name).toBe(alias);
      expect(body.messages[1]?.content[0]?.name).toBe(alias);
    });
  });

  describe("rejections", () => {
    it("rejects malformed bodies with invalid_request_error", () => {
      for (const body of [
        null,
        { ...base, model: "" },
        { ...base, messages: [] },
        { ...base, max_tokens: 0 },
        { ...base, messages: [{ role: "tool", content: "x" }] },
        { ...base, system: 5 },
      ]) {
        const error = rejection(body);
        expect([error.errorType, error.status]).toEqual(["invalid_request_error", 400]);
      }
    });

    it("rejects server tools instead of dropping them", () => {
      expect(
        rejection({ ...base, tools: [{ type: "web_search_20250305", name: "web_search" }] })
          .message,
      ).toMatch(/not supported/);
    });
  });
});
