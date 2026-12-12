import type { LauncherChatStyle } from "~/lib/appLauncher";

export function sidebarAppearance(
  style: LauncherChatStyle,
  driver: string | null | undefined,
  agentId?: string,
) {
  const id = driver === "acpRegistry" ? agentId : driver;
  const provider =
    id &&
    ["claude", "claudeAgent", "anthropic", "claude-code", "claude-acp", "claude-code-acp"].includes(
      id,
    )
      ? "claude"
      : id && ["codex", "codex-acp", "openai", "chatgpt"].includes(id)
        ? "chatgpt"
        : null;
  const appearance = style === "auto" ? provider : style === "native" ? null : style;
  return {
    appearance,
    showAcp: driver === "acpRegistry" && provider !== null && provider === appearance,
    override: provider !== null && appearance !== null && provider !== appearance,
  };
}
