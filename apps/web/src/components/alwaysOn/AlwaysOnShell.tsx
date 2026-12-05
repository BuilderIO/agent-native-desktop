import { IconStarFilled } from "@tabler/icons-react";
import { useNavigate, useParams } from "@tanstack/react-router";
import { alwaysOnBotDisplayName } from "@t3tools/shared/alwaysOnPolicy";
import { useGT } from "gt-react";
import { useEffect, useRef, type ReactElement, type ReactNode } from "react";
import { hideWorkspaceApp } from "@agent-native/shell";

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
  className,
}: {
  readonly renderTooltip: (label: string, control: ReactElement) => ReactNode;
  /** The host rail's button look. */
  readonly className?: string;
}) {
  const gt = useGT();
  const navigate = useNavigate();
  const alwaysOn = useAlwaysOn();
  const params = useParams({ strict: false });
  const openBot = useOpenAlwaysOnBot(alwaysOn.environmentId);
  const state = alwaysOn.state;
  const bot = alwaysOn.enabled ? state?.bots.find((candidate) => candidate.isDefault) : undefined;
  const name = bot
    ? alwaysOnBotDisplayName(bot, state?.bots.length ?? 1, {
        assistant: gt("Assistant"),
        mainAssistant: gt("Main assistant"),
      })
    : gt("Assistant");
  const unread = state === null || bot === undefined ? 0 : unreadCountForBot(state, bot.id);
  const active =
    bot?.threadId != null &&
    params.threadId === bot.threadId &&
    params.environmentId === alwaysOn.environmentId;
  return renderTooltip(
    name,
    <button
      type="button"
      aria-label={unread > 0 ? `${name} (${gt("{count} new", { count: unread })})` : name}
      aria-current={active ? "page" : undefined}
      data-testid="always-on-rail-button"
      onClick={() => {
        hideWorkspaceApp();
        if (bot !== undefined) void openBot(bot);
        else
          void navigate({
            to: alwaysOn.environmentId === null ? "/settings/connections" : "/settings/threads",
          });
      }}
      className={
        className ??
        "relative flex size-8 shrink-0 cursor-pointer items-center justify-center rounded-(--control-radius) text-sidebar-muted-foreground transition-colors hover:bg-sidebar-row-hover hover:text-sidebar-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring aria-[current=page]:bg-sidebar-row-active aria-[current=page]:text-sidebar-foreground [-webkit-app-region:no-drag]"
      }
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
