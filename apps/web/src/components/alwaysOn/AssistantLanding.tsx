import { useNavigate } from "@tanstack/react-router";
import { useEffect, useState, type ReactNode } from "react";

import { defaultAlwaysOnBot, useAlwaysOn, useAlwaysOnCommands } from "../../state/alwaysOn";

/**
 * Opens the default bot's long-running chat in place of a fresh draft. A bot that cannot start
 * (no provider ready, server error) falls back to the ordinary landing rather than a blank page.
 */
export function AssistantLanding({ fallback }: { readonly fallback: ReactNode }) {
  const alwaysOn = useAlwaysOn();
  const commands = useAlwaysOnCommands();
  const navigate = useNavigate();
  const [failed, setFailed] = useState(false);
  const { environmentId, state } = alwaysOn;
  const bot = state === null ? null : defaultAlwaysOnBot(state);
  const botId = bot?.id ?? null;
  const knownThreadId = bot?.threadId ?? null;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- starts the bot's chat on the server and moves the router to it
  useEffect(() => {
    if (environmentId === null || botId === null) return;
    let cancelled = false;
    void (async () => {
      let threadId = knownThreadId;
      if (threadId === null) {
        const result = await commands.ensureBot({ environmentId, input: { id: botId } });
        if (result._tag !== "Success") {
          if (!cancelled) setFailed(true);
          return;
        }
        threadId = result.value.bot.threadId;
      }
      if (cancelled) return;
      if (threadId === null) {
        setFailed(true);
        return;
      }
      await navigate({
        to: "/$environmentId/$threadId",
        params: { environmentId, threadId },
        replace: true,
      });
    })();
    return () => {
      cancelled = true;
    };
  }, [commands, environmentId, botId, knownThreadId, navigate]);

  if (!alwaysOn.enabled || failed || alwaysOn.error !== null) return fallback;
  if (state !== null && botId === null) return fallback;
  return null;
}
