// oxlint-disable effecttsgo/node-builtin-import -- Effect's Crypto has no incremental digest.
/**
 * Anthropic Messages request -> Builder gateway request. The gateway differs in
 * three ways: its `tool_choice` shape, a single `reasoning_effort` enum for
 * thinking, and no sampling parameters.
 */
import * as NodeCrypto from "node:crypto";

import { BuilderProxyError } from "./proxyError.ts";

type JsonObject = Record<string, unknown>;

const PROVIDER_TOOL_NAME_MAX_LENGTH = 64;

const REASONING_EFFORTS = new Set([
  "auto",
  "none",
  "minimal",
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
]);

/** Gateway-side tool names (aliased when longer than providers accept) <-> the names the client uses. */
export interface ToolNameMap {
  readonly toGateway: (name: string) => string;
  readonly toClient: (name: string) => string;
}

const invalid = (message: string): BuilderProxyError =>
  new BuilderProxyError({ type: "invalid_request_error", code: "invalid_request", message });

const isObject = (value: unknown): value is JsonObject =>
  value !== null && typeof value === "object" && !Array.isArray(value);

function toolAlias(name: string): string {
  const digest = NodeCrypto.createHash("sha256").update(name).digest("hex").slice(0, 24);
  return `tool_${digest}`;
}

function createToolNameMap(names: Iterable<string>): ToolNameMap {
  const toGateway = new Map<string, string>();
  const toClient = new Map<string, string>();
  for (const name of names) {
    if (name.length <= PROVIDER_TOOL_NAME_MAX_LENGTH) continue;
    const alias = toolAlias(name);
    toGateway.set(name, alias);
    toClient.set(alias, name);
  }
  return {
    toGateway: (name) => toGateway.get(name) ?? name,
    toClient: (name) => toClient.get(name) ?? name,
  };
}

/**
 * Thinking budgets come from the harness's own level ladder (1k, 2k, 8k, 16k tokens),
 * so each level maps to the effort of the same name rather than rounding up.
 */
function effortFromBudget(budgetTokens: number): string {
  if (budgetTokens <= 2048) return "low";
  if (budgetTokens <= 8192) return "medium";
  return "high";
}

function resolveReasoningEffort(body: JsonObject): string | undefined {
  const thinking = isObject(body.thinking) ? body.thinking : undefined;
  if (thinking?.type === "disabled") return "none";
  const outputConfig = isObject(body.output_config) ? body.output_config : undefined;
  const effort = outputConfig?.effort;
  if (typeof effort === "string") {
    if (!REASONING_EFFORTS.has(effort)) {
      throw invalid(`Unsupported output_config.effort "${effort}".`);
    }
    return effort;
  }
  if (thinking?.type === "enabled" && typeof thinking.budget_tokens === "number") {
    return effortFromBudget(thinking.budget_tokens);
  }
  return undefined;
}

function translateToolChoice(
  toolChoice: unknown,
  toolCount: number,
  onlyTool: string | undefined,
  toGateway: (name: string) => string,
): unknown {
  if (toolChoice === undefined || toolChoice === null) return undefined;
  const type = isObject(toolChoice) ? toolChoice.type : toolChoice;
  switch (type) {
    case "auto":
      return "auto";
    case "none":
      return "none";
    case "tool": {
      const name = isObject(toolChoice) ? toolChoice.name : undefined;
      if (typeof name !== "string") throw invalid('tool_choice of type "tool" needs a name.');
      return { type: "tool", name: toGateway(name) };
    }
    case "any":
      // The gateway cannot require "some tool". With one tool, forcing it is exact;
      // otherwise "auto" is the closest the gateway offers.
      if (toolCount === 0) return undefined;
      return toolCount === 1 && onlyTool !== undefined
        ? { type: "tool", name: toGateway(onlyTool) }
        : "auto";
    default:
      throw invalid("Unsupported tool_choice.");
  }
}

function collectToolUses(messages: ReadonlyArray<JsonObject>): Map<string, JsonObject> {
  const toolUses = new Map<string, JsonObject>();
  for (const message of messages) {
    if (message.role !== "assistant" || !Array.isArray(message.content)) continue;
    for (const block of message.content) {
      if (isObject(block) && block.type === "tool_use" && typeof block.id === "string") {
        toolUses.set(block.id, block);
      }
    }
  }
  return toolUses;
}

function translateBlock(
  block: unknown,
  toolUses: ReadonlyMap<string, JsonObject>,
  toGateway: (name: string) => string,
): unknown | undefined {
  if (!isObject(block)) throw invalid("Message content blocks must be objects.");
  switch (block.type) {
    // The gateway never mints thinking signatures, so a replayed block can only carry an
    // empty or foreign one, which the upstream provider would reject.
    case "thinking":
    case "redacted_thinking":
      return undefined;
    case "tool_use":
      return typeof block.name === "string" ? { ...block, name: toGateway(block.name) } : block;
    case "tool_result": {
      const origin =
        typeof block.tool_use_id === "string" ? toolUses.get(block.tool_use_id) : undefined;
      if (origin === undefined || typeof origin.name !== "string") return block;
      return {
        ...block,
        tool_name: toGateway(origin.name),
        tool_input: JSON.stringify(origin.input ?? {}),
      };
    }
    default:
      return block;
  }
}

function translateMessages(
  messages: ReadonlyArray<unknown>,
  toGateway: (name: string) => string,
): unknown[] {
  const objects = messages.map((message) => {
    if (!isObject(message)) throw invalid("Each message must be an object.");
    if (message.role !== "user" && message.role !== "assistant" && message.role !== "system") {
      throw invalid(`Unsupported message role "${String(message.role)}".`);
    }
    return message;
  });
  const toolUses = collectToolUses(objects);
  const translated: unknown[] = [];
  for (const message of objects) {
    const { content } = message;
    if (typeof content === "string") {
      translated.push(message);
      continue;
    }
    if (!Array.isArray(content)) throw invalid("Message content must be a string or an array.");
    const blocks = content
      .map((block) => translateBlock(block, toolUses, toGateway))
      .filter((block) => block !== undefined);
    if (blocks.length === 0) continue;
    translated.push({ ...message, content: blocks });
  }
  return translated;
}

function translateSystem(system: unknown): unknown {
  if (system === undefined || system === null) return undefined;
  if (typeof system === "string") return system.length > 0 ? system : undefined;
  if (Array.isArray(system)) {
    const blocks = system.filter((block) => !(isObject(block) && block.text === ""));
    for (const block of blocks) {
      if (!isObject(block) || block.type !== "text") {
        throw invalid("system blocks must be text blocks.");
      }
    }
    return blocks.length > 0 ? blocks : undefined;
  }
  throw invalid("system must be a string or an array of text blocks.");
}

function translateTools(tools: unknown, toGateway: (name: string) => string): JsonObject[] {
  if (tools === undefined || tools === null) return [];
  if (!Array.isArray(tools)) throw invalid("tools must be an array.");
  return tools.map((tool) => {
    if (!isObject(tool) || typeof tool.name !== "string") {
      throw invalid("Each tool needs a name.");
    }
    if (tool.type !== undefined && tool.type !== "custom") {
      throw invalid(
        `Server tool "${String(tool.type)}" is not supported through the Builder gateway.`,
      );
    }
    const { type: _type, ...rest } = tool;
    return { ...rest, name: toGateway(tool.name) };
  });
}

export interface TranslatedRequest {
  readonly gatewayBody: JsonObject;
  readonly stream: boolean;
  readonly model: string;
  readonly toolNames: ToolNameMap;
}

export function translateAnthropicRequest(body: unknown): TranslatedRequest {
  if (!isObject(body)) throw invalid("Request body must be a JSON object.");
  const model = typeof body.model === "string" ? body.model.trim() : "";
  if (model.length === 0) throw invalid("model is required.");
  if (!Array.isArray(body.messages) || body.messages.length === 0) {
    throw invalid("messages must be a non-empty array.");
  }
  if (
    body.max_tokens !== undefined &&
    !(Number.isInteger(body.max_tokens) && (body.max_tokens as number) > 0)
  ) {
    throw invalid("max_tokens must be a positive integer.");
  }

  const names = new Set<string>();
  if (Array.isArray(body.tools)) {
    for (const tool of body.tools) {
      if (isObject(tool) && typeof tool.name === "string") names.add(tool.name);
    }
  }
  for (const message of body.messages) {
    if (!isObject(message) || !Array.isArray(message.content)) continue;
    for (const block of message.content) {
      if (isObject(block) && block.type === "tool_use" && typeof block.name === "string") {
        names.add(block.name);
      }
    }
  }
  const toolNames = createToolNameMap(names);

  const messages = translateMessages(body.messages, toolNames.toGateway);
  if (messages.length === 0) throw invalid("messages has no content the gateway can accept.");
  const tools = translateTools(body.tools, toolNames.toGateway);
  const system = translateSystem(body.system);
  const onlyTool =
    tools.length === 1 && Array.isArray(body.tools) && isObject(body.tools[0])
      ? String(body.tools[0].name)
      : undefined;
  const toolChoice = translateToolChoice(
    body.tool_choice,
    tools.length,
    onlyTool,
    toolNames.toGateway,
  );
  const reasoningEffort = resolveReasoningEffort(body);
  const stopSequences =
    Array.isArray(body.stop_sequences) && body.stop_sequences.length > 0
      ? body.stop_sequences
      : undefined;

  const gatewayBody: JsonObject = {
    model,
    messages,
    ...(system !== undefined ? { system } : {}),
    ...(tools.length > 0 ? { tools } : {}),
    ...(toolChoice !== undefined && tools.length > 0 ? { tool_choice: toolChoice } : {}),
    ...(body.max_tokens !== undefined ? { max_tokens: body.max_tokens } : {}),
    ...(reasoningEffort !== undefined ? { reasoning_effort: reasoningEffort } : {}),
    ...(stopSequences !== undefined ? { stop_sequences: stopSequences } : {}),
  };
  return { gatewayBody, stream: body.stream === true, model, toolNames };
}
