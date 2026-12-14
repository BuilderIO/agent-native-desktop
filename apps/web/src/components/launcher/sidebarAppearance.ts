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
