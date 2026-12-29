import type { AlwaysOnBotIcon, ProactiveCardKind } from "@t3tools/contracts/alwaysOn";

import type { AppSymbolName } from "../../components/ui/AppSymbol";

export const ALWAYS_ON_BOT_SYMBOLS: Readonly<Record<AlwaysOnBotIcon, AppSymbolName>> = {
  bot: "robot",
  inbox: "tray.and.arrow.down",
  calendar: "calendar.badge.clock",
  bolt: "bolt.circle",
  book: "book",
  heart: "heart",
  compass: "compass.drawing",
  terminal: "terminal",
};

export const PROACTIVE_CARD_SYMBOLS: Readonly<Record<ProactiveCardKind, AppSymbolName>> = {
  note: "doc.text",
  calendar_glance: "calendar",
  mail_digest: "envelope",
  task_rollup: "checkmark.circle",
  app_view: "square.grid.2x2",
  slack_watch: "bubble.left.and.bubble.right",
};
