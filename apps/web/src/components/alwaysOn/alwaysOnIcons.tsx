import type { AlwaysOnBotIcon } from "@t3tools/contracts/alwaysOn";
import {
  IconBolt,
  IconBook,
  IconCalendar,
  IconCompass,
  IconHeart,
  IconInbox,
  IconCircle,
  IconTerminal2,
  type Icon,
} from "@tabler/icons-react";

const ALWAYS_ON_ICONS: Readonly<Record<AlwaysOnBotIcon, Icon>> = {
  bot: IconCircle,
  inbox: IconInbox,
  calendar: IconCalendar,
  bolt: IconBolt,
  book: IconBook,
  heart: IconHeart,
  compass: IconCompass,
  terminal: IconTerminal2,
};

export function AlwaysOnBotGlyph({
  icon,
  className,
}: {
  readonly icon: AlwaysOnBotIcon;
  readonly className?: string;
}) {
  const Glyph = ALWAYS_ON_ICONS[icon];
  return <Glyph aria-hidden="true" className={className} />;
}
