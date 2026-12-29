import type { AlwaysOnBot } from "@t3tools/contracts/alwaysOn";

export function isSidebarAssistantVisible(bot: AlwaysOnBot, alwaysOnEnabled: boolean) {
  return alwaysOnEnabled || !bot.isDefault;
}
