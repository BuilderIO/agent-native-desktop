import type * as EffectAcpSchema from "effect-acp/compat";

export interface SessionMcpServerChoices {
  readonly capabilities: EffectAcpSchema.InitializeResponse["agentCapabilities"];
  readonly acp: ReadonlyArray<EffectAcpSchema.McpServer>;
  readonly http: ReadonlyArray<EffectAcpSchema.McpServer>;
  readonly stdio: ReadonlyArray<EffectAcpSchema.McpServer>;
  /** The agent takes HTTP servers although its initialize reply does not say so (Hermes). */
  readonly httpUnadvertised: boolean;
  /** Keep HTTP servers in the selected stdio list without promoting HTTP-only transports (Antigravity). */
  readonly keepUnadvertisedHttp?: boolean;
}

/** The MCP transport an agent advertises, falling back to the stdio servers every ACP agent must accept. */
export function selectSessionMcpServers(
  choices: SessionMcpServerChoices,
): ReadonlyArray<EffectAcpSchema.McpServer> {
  const mcpCapabilities = choices.capabilities?.mcpCapabilities;
  const httpAllowed = mcpCapabilities?.http === true || choices.httpUnadvertised;
  const keepHttp = httpAllowed || choices.keepUnadvertisedHttp === true;
  const selected =
    mcpCapabilities?.acp === true && choices.acp.length > 0
      ? choices.acp
      : httpAllowed && choices.http.length > 0
        ? choices.http
        : choices.stdio;
  // Stdio is the only transport every agent must accept; an agent that
  // does not advertise http rejects the whole session over one entry.
  if (keepHttp || !selected.some((server) => "type" in server && server.type === "http")) {
    return selected;
  }
  return selected.filter((server) => !("type" in server) || server.type !== "http");
}
