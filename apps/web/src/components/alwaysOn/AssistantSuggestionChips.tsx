import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2Run } from "@t3tools/contracts/orchestrationV2";
import { ALWAYS_ON_DEFAULT_THREAD_ID } from "@t3tools/shared/alwaysOnPolicy";
import { IconX } from "@tabler/icons-react";
import { useGT, useMessages } from "gt-react";
import { useState, useSyncExternalStore } from "react";

import type { ChatMessage, Thread } from "../../types";
import { toastManager } from "../ui/toast";
import { Button } from "../ui/button";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { usePromptSuggestion } from "../chat/usePromptSuggestion";
import { assistantSuggestions, lastExchange } from "./assistantSuggestions.logic";
import { connectedServices, useAlwaysOnConnections } from "./useAlwaysOnConnections";

// Dismissed rows, keyed by the message the row follows, kept across remounts like prompt suggestions.
let dismissedKeys: ReadonlySet<string> = new Set();
const listeners = new Set<() => void>();
const subscribeDismissed = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};
const readDismissed = () => dismissedKeys;

/**
 * One-click follow-ups above the Assistant's composer for what was just discussed. Before the
 * person's first message the welcome card carries the starters instead. Hidden while a turn runs.
 */
export function AssistantSuggestionChips({
  environmentId,
  thread,
  runs,
  messages,
  running,
  onSend,
}: {
  readonly environmentId: EnvironmentId;
  readonly thread: Thread | undefined;
  readonly runs: ReadonlyArray<OrchestrationV2Run>;
  readonly messages: ReadonlyArray<ChatMessage>;
  readonly running: boolean;
  readonly onSend: (prompt: string) => Promise<void>;
}) {
  const gt = useGT();
  const m = useMessages();
  const connections = useAlwaysOnConnections(environmentId);
  const { suggestion: predicted } = usePromptSuggestion(environmentId, thread, runs);
  const dismissed = useSyncExternalStore(subscribeDismissed, readDismissed);
  const [sending, setSending] = useState(false);
  const last = messages.at(-1);
  if (running || sending || last === undefined || last.streaming || last.role !== "assistant") {
    return null;
  }
  const rowKey = `${environmentId}\u0000${last.id}`;
  if (dismissed.has(rowKey)) return null;
  const chips = assistantSuggestions(
    {
      connected: connectedServices(connections),
      predicted: predicted?.text ?? null,
      workflowDiscoveryAvailable: thread?.id === ALWAYS_ON_DEFAULT_THREAD_ID,
      ...lastExchange(messages),
    },
    (suggestion) => (suggestion.translated ? m(suggestion.prompt) : suggestion.prompt),
  );
  if (chips.length === 0) return null;
  const dismiss = () => {
    dismissedKeys = new Set(dismissedKeys).add(rowKey);
    for (const listener of listeners) listener();
  };
  return (
    <div
      role="group"
      aria-label={gt`Suggested prompts`}
      data-testid="assistant-suggestion-chips"
      className="mb-2 flex flex-wrap items-center gap-1.5 px-1"
    >
      {chips.map((chip) => (
        <Tooltip key={chip.key}>
          <TooltipTrigger
            render={
              <Button
                size="xs"
                variant="secondary"
                className="max-w-full min-w-0"
                onClick={() => {
                  setSending(true);
                  onSend(chip.prompt)
                    .catch((cause: unknown) =>
                      toastManager.add({
                        type: "error",
                        title: gt`Could not send`,
                        description: cause instanceof Error ? cause.message : undefined,
                      }),
                    )
                    .finally(() => setSending(false));
                }}
              />
            }
          >
            <span className="truncate">{chip.prompt}</span>
          </TooltipTrigger>
          <TooltipPopup side="top">{chip.prompt}</TooltipPopup>
        </Tooltip>
      ))}
      <Button
        size="icon-xs"
        variant="ghost-muted"
        aria-label={gt`Dismiss suggestions`}
        onClick={dismiss}
      >
        <IconX aria-hidden="true" />
      </Button>
    </div>
  );
}
