import { useEffect, useRef } from "react";

import { landOnServers } from "../agent-native-chat/chatBackend";
import { useAlwaysOn } from "../../state/alwaysOn";
import { agentIntroduced, markAgentIntroduced } from "./agentIntro";

/**
 * The hosted chat is the default landing and says nothing about an Agent on your own Mac, so each
 * launch where a machine runs the Agent opens on the machines' Home, where it is pinned. The first
 * time this install sees any machine it lands there too, where the Agent, or the reason it is
 * missing, is the first thing on screen.
 */
export function useAlwaysOnIntro() {
  const { status } = useAlwaysOn();
  const handled = useRef(false);
  const kind = status.kind;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- once per launch: switches the Chats backend to the machines
  useEffect(() => {
    if (handled.current || kind === "none") return;
    handled.current = true;
    void (async () => {
      let firstRun: boolean;
      try {
        firstRun = !(await agentIntroduced());
        if (firstRun) await markAgentIntroduced();
      } catch (cause) {
        // Without a remembered flag the intro would repeat on every launch.
        console.error("Could not remember that the Agent was introduced; not switching.", cause);
        return;
      }
      if (firstRun || kind === "ready") landOnServers();
    })();
  }, [kind]);
}
