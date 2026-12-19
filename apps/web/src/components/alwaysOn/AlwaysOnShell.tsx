import { useEffect, useRef } from "react";
import { useAlwaysOn } from "../../state/alwaysOn";
import { useSidebar } from "../ui/sidebar";
import { agentIntroduced, markAgentIntroduced } from "./alwaysOnIntro";

/**
 * The first time this device runs a build with the Agent, open the sidebar so its Assistant row
 * is on screen; launch itself always lands on a new chat.
 */
export function AlwaysOnIntro() {
  const alwaysOn = useAlwaysOn();
  const { isMobile, setOpen } = useSidebar();
  const defaultBot = alwaysOn.state?.bots.find((bot) => bot.isDefault) ?? null;
  const handled = useRef(false);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- one-time first-run: reveals the sidebar so the Assistant row is visible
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
  }, [alwaysOn.enabled, defaultBot, isMobile, setOpen]);

  return null;
}
