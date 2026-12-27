/**
 * This server's own tool names under each provider's server prefix, read one strict way by both
 * the precision shadow review and the follow-up labels.
 */

// Claude sends `mcp__t3-code__<tool>`, Pi that or its alias `mcp__t3_code__<tool>`, Codex
// `t3-code.<tool>`, and OpenCode `<server>_<tool>`, where the server is `t3-code` or, one per
// thread, `t3-code-<16 lowercase hex>`. A bare name is also ours. Nothing else is: a foreign
// server's tool can carry the same bare name.
const OWN_SERVER_PREFIX = /^(?:mcp__t3[-_]code__|t3-code(?:__|\.|_)|t3-code-[0-9a-f]{16}_)/u;

/** The bare tool name when the full name is ours under a known prefix and is one of `ownTools`. */
export function resolveOwnTool(
  toolName: string | null | undefined,
  ownTools: ReadonlySet<string>,
): string | undefined {
  if (toolName === null || toolName === undefined) return undefined;
  const name = toolName.trim().replace(OWN_SERVER_PREFIX, "");
  return ownTools.has(name) ? name : undefined;
}
