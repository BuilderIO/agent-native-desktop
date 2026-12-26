import type { DesktopWorkspaceMetadata } from "@t3tools/contracts/ipc";

export const DEFAULT_AGENT_NATIVE_MCP_URL = "https://dispatch.agent-native.com/mcp";

const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "::1", "[::1]", "0.0.0.0"]);

function parseHostedAuthorityOrigin(authority: string): string | null {
  const trimmed = authority.trim();
  if (!trimmed) return null;
  const candidate = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
  if (!URL.canParse(candidate)) return null;
  const parsed = new URL(candidate);
  if (parsed.protocol !== "https:") return null;
  const hostname = parsed.hostname.toLowerCase();
  if (LOOPBACK_HOSTS.has(hostname) || hostname.endsWith(".local")) return null;
  return parsed.origin;
}

export function resolveAgentNativeMcpUrl(
  workspaces: readonly Pick<DesktopWorkspaceMetadata, "connection">[] | null | undefined,
): string {
  if (workspaces) {
    for (const workspace of workspaces) {
      if (workspace.connection.kind !== "hosted") continue;
      const origin = parseHostedAuthorityOrigin(workspace.connection.authority);
      if (origin !== null) return `${origin}/mcp`;
    }
  }
  return DEFAULT_AGENT_NATIVE_MCP_URL;
}

export function buildAgentNativeMcpSetupPrompt(
  mcpUrl: string = DEFAULT_AGENT_NATIVE_MCP_URL,
): string {
  const normalizedUrl = mcpUrl.trim() || DEFAULT_AGENT_NATIVE_MCP_URL;
  return [
    `Connect to my Agent-Native workspace using the MCP server at ${normalizedUrl}.`,
    "Once connected, use Agent-Native tools to work with my apps and open Agent-Native apps inline when helpful.",
  ].join("\n\n");
}
