import type { AlwaysOnBot, AlwaysOnBotColor } from "@t3tools/contracts";

import { cn } from "../../lib/utils";
import { AlwaysOnBotGlyph } from "./alwaysOnIcons";

export const BOT_COLORS = {
  blue: "bg-blue-500",
  green: "bg-green-500",
  amber: "bg-amber-500",
  violet: "bg-violet-500",
  pink: "bg-pink-500",
} satisfies Record<AlwaysOnBotColor, string>;

export function BotAvatar({ bot }: { readonly bot: Pick<AlwaysOnBot, "color" | "icon"> }) {
  return (
    <span className="relative grid size-9 shrink-0 place-items-center rounded-full bg-muted">
      <AlwaysOnBotGlyph icon={bot.icon} className="size-4 text-foreground" />
      <span
        aria-hidden
        className={cn(
          "absolute right-0 bottom-0 size-2.5 rounded-full ring-2 ring-background",
          BOT_COLORS[bot.color ?? "blue"],
        )}
      />
    </span>
  );
}
