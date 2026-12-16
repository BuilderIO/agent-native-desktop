import { modelChatStyle } from "@t3tools/shared/model";
import type { LauncherChatStyle } from "~/lib/appLauncher";

export function sidebarAppearance(
  style: LauncherChatStyle,
  driver: string | null | undefined,
  agentId?: string,
  model?: string | null,
) {
  const id = driver === "acpRegistry" ? agentId : driver;
  const provider = modelChatStyle(model, id) ?? null;
  const appearance = style === "auto" ? provider : style === "native" ? null : style;
  return {
    appearance,
    showAcp: driver === "acpRegistry" && provider !== null && provider === appearance,
    override: provider !== null && appearance !== null && provider !== appearance,
  };
}

export function appChatHeading(input: {
  title: string;
  appName: string | undefined;
  renamed: boolean | undefined;
  provider: string | undefined;
  driver: string | null | undefined;
  agentId: string | undefined;
  model: string | null;
  draft: boolean;
}) {
  if (
    !input.appName ||
    input.renamed ||
    (!input.draft && input.title !== input.appName && input.title !== "New thread")
  ) {
    return input.title;
  }
  const family = sidebarAppearance("auto", input.driver, input.agentId, input.model).appearance;
  return family === "chatgpt"
    ? "ChatGPT"
    : family === "claude"
      ? "Claude"
      : (input.provider ?? input.title);
}
