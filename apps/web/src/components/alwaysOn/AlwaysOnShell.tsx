import { IconStarFilled } from "@tabler/icons-react";
import { useParams } from "@tanstack/react-router";
import { useGT } from "gt-react";
import { useEffect, useRef, type ReactElement, type ReactNode } from "react";

import { unreadCountForBot, useAlwaysOn } from "../../state/alwaysOn";
import { useSidebar } from "../ui/sidebar";
import { agentIntroduced, markAgentIntroduced } from "./alwaysOnIntro";
import { useOpenAlwaysOnBot } from "./useOpenAlwaysOnBot";

/**
 * The first time this device runs a build with the Agent, bring the Agent forward: a restored
 * workspace app and a collapsed sidebar otherwise leave nothing on screen that says it exists.
 */
export function AlwaysOnIntro() {
  const alwaysOn = useAlwaysOn();
  const { isMobile, setOpen } = useSidebar();
  const openBot = useOpenAlwaysOnBot(alwaysOn.environmentId);
  const defaultBot = alwaysOn.state?.bots.find((bot) => bot.isDefault) ?? null;
  const handled = useRef(false);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- one-time first-run: reveals the sidebar and moves the router to the Agent's chat
  useEffect(() => {
    if (!alwaysOn.enabled || defaultBot === null || handled.current) return;
    handled.current = true;
    try {
      if (agentIntroduced()) return;
      markAgentIntroduced();
    } catch (cause) {
      // Without a remembered flag the intro would repeat on every launch.
      console.error("Could not remember that the Agent was introduced; not opening it.", cause);
      return;
    }
    if (!isMobile) setOpen(true);
    void openBot(defaultBot);
  }, [alwaysOn.enabled, defaultBot, isMobile, openBot, setOpen]);

  return null;
}

/** The Agent in the collapsed rail, so it stays one click away with the sidebar closed. */
export function AlwaysOnRailButton({
  renderTooltip,
}: {
  readonly renderTooltip: (label: string, control: ReactElement) => ReactNode;
}) {
  const gt = useGT();
  const alwaysOn = useAlwaysOn();
  const params = useParams({ strict: false });
  const openBot = useOpenAlwaysOnBot(alwaysOn.environmentId);
  const state = alwaysOn.state;
  const bot = state?.bots.find((candidate) => candidate.isDefault);
  if (!alwaysOn.enabled || state === null || bot === undefined) return null;

  const unread = unreadCountForBot(state, bot.id);
  const active = bot.threadId !== null && params.threadId === bot.threadId;
  return renderTooltip(
    bot.name,
    <button
      type="button"
      aria-label={unread > 0 ? `${bot.name} (${gt("{count} new", { count: unread })})` : bot.name}
      aria-current={active ? "page" : undefined}
      data-testid="always-on-rail-button"
      onClick={() => void openBot(bot)}
      className="relative flex size-8 shrink-0 cursor-pointer items-center justify-center rounded-(--control-radius) text-sidebar-muted-foreground transition-colors hover:bg-sidebar-row-hover hover:text-sidebar-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring aria-[current=page]:bg-sidebar-row-active aria-[current=page]:text-sidebar-foreground [-webkit-app-region:no-drag]"
    >
      <IconStarFilled aria-hidden="true" className="size-[17px] text-warning" />
      {unread > 0 ? (
        <span
          aria-hidden="true"
          className="absolute top-1 right-1 size-2 rounded-full bg-primary ring-2 ring-sidebar"
        />
      ) : null}
    </button>,
  );
}
