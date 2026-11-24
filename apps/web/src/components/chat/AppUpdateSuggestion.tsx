import { createContext, use, useId, useState, type ReactNode } from "react";
import { useGT } from "gt-react";
import { PlusIcon } from "lucide-react";
import { Button } from "../ui/button";
import type { latestAppUpdateSuggestion } from "./AppUpdateSuggestion.logic";

type Suggestion = NonNullable<ReturnType<typeof latestAppUpdateSuggestion>>;
const SuggestionContext = createContext<{
  suggestion: Suggestion | null;
  onSend: ((prompt: string) => Promise<void>) | undefined;
}>({ suggestion: null, onSend: undefined });

export function AppUpdateSuggestionProvider({
  suggestion,
  onSend,
  children,
}: {
  suggestion: Suggestion | null;
  onSend: ((prompt: string) => Promise<void>) | undefined;
  children: ReactNode;
}) {
  return <SuggestionContext value={{ suggestion, onSend }}>{children}</SuggestionContext>;
}

export function AppUpdateSuggestion({ messageId }: { messageId: string }) {
  const { suggestion, onSend } = use(SuggestionContext);
  if (!suggestion || suggestion.messageId !== messageId || !onSend) return null;
  return <SuggestionChip key={messageId} suggestion={suggestion} onSend={onSend} />;
}

function SuggestionChip({
  suggestion,
  onSend,
}: {
  suggestion: Suggestion;
  onSend: (prompt: string) => Promise<void>;
}) {
  const gt = useGT();
  const [sent, setSent] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const id = useId();
  const showPrompt = suggestion.prompt !== suggestion.label;
  if (sent) return null;
  return (
    <div className="mt-3 max-w-full">
      <Button
        variant="outline"
        size="sm-multiline"
        aria-labelledby={`${id}-label`}
        aria-describedby={showPrompt ? `${id}-prompt` : undefined}
        onClick={async () => {
          setSent(true);
          setError(null);
          await onSend(suggestion.prompt).catch(() => {
            setSent(false);
            setError(gt("Could not send. Try again."));
          });
        }}
      >
        <PlusIcon aria-hidden="true" />
        <span className="flex min-w-0 flex-col text-left wrap-break-word">
          <span id={`${id}-label`}>{suggestion.label}</span>
          {/* The prompt is what a click sends, so it is never hidden behind the label. */}
          {showPrompt ? (
            <span id={`${id}-prompt`} className="text-xs font-normal text-muted-foreground">
              {suggestion.prompt}
            </span>
          ) : null}
        </span>
      </Button>
      {error ? (
        <p role="alert" className="mt-1 text-xs text-destructive">
          {error}
        </p>
      ) : null}
    </div>
  );
}
