import type * as EffectAcpSchema from "effect-acp/compat";

export interface SessionMcpServerChoices {
  readonly capabilities: EffectAcpSchema.InitializeResponse["agentCapabilities"];
  readonly acp: ReadonlyArray<EffectAcpSchema.McpServer>;
  readonly http: ReadonlyArray<EffectAcpSchema.McpServer>;
  readonly stdio: ReadonlyArray<EffectAcpSchema.McpServer>;
  /** The agent takes HTTP servers although its initialize reply does not say so (Hermes). */
  readonly httpUnadvertised: boolean;
}

/** The MCP transport an agent advertises, falling back to the stdio servers every ACP agent must accept. */
export function selectSessionMcpServers(
  choices: SessionMcpServerChoices,
): ReadonlyArray<EffectAcpSchema.McpServer> {
  const mcpCapabilities = choices.capabilities?.mcpCapabilities;
  if (mcpCapabilities?.acp === true && choices.acp.length > 0) {
    return choices.acp;
  }
  if ((mcpCapabilities?.http === true || choices.httpUnadvertised) && choices.http.length > 0) {
    return choices.http;
  }
  return choices.stdio;
}
