import type { EnvironmentId, OrchestrationV2Run } from "@t3tools/contracts";
import { IconX } from "@tabler/icons-react";
import { useGT, useMessages } from "gt-react";
import { useState, useSyncExternalStore } from "react";

import type { ChatMessage, Thread } from "../../types";
import { toastManager } from "../ui/toast";
import { Button } from "../ui/button";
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
 * One-click next prompts above the Assistant's composer: connect-time starters until the person
 * writes, then follow-ups for what was just discussed. Hidden while a turn runs.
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
    { connected: connectedServices(connections), predicted, ...lastExchange(messages) },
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
      aria-label={gt("Suggested prompts")}
      data-testid="assistant-suggestion-chips"
      className="mb-2 flex items-start gap-1 px-1"
    >
      <div className="flex min-w-0 flex-1 flex-wrap gap-1.5">
        {chips.map((chip) => (
          <Button
            key={chip.key}
            size="sm-multiline"
            variant="outline"
            className="max-w-full"
            onClick={() => {
              setSending(true);
              onSend(chip.prompt)
                .catch((cause: unknown) =>
                  toastManager.add({
                    type: "error",
                    title: gt("Could not send"),
                    description: cause instanceof Error ? cause.message : undefined,
                  }),
                )
                .finally(() => setSending(false));
            }}
          >
            <span className="wrap-anywhere">{chip.prompt}</span>
          </Button>
        ))}
      </div>
      <Button
        size="icon-sm"
        variant="ghost-muted"
        className="shrink-0"
        aria-label={gt("Dismiss suggestions")}
        onClick={dismiss}
      >
        <IconX aria-hidden="true" />
      </Button>
    </div>
  );
}
