import { createContext, use, useRef, useState, type ReactNode } from "react";
import { PlusIcon, XIcon } from "lucide-react";
import type { ActionSuggestion, ActionSuggestionReceipt } from "@t3tools/contracts";
import { Button } from "../ui/button";
import type {
  latestAppActionSuggestions,
  latestAppUpdateSuggestion,
} from "./AppUpdateSuggestion.logic";

type Suggestion = NonNullable<ReturnType<typeof latestAppUpdateSuggestion>>;
type ActionSuggestions = NonNullable<ReturnType<typeof latestAppActionSuggestions>>;
type ExecuteSuggestion = (suggestion: ActionSuggestion) => Promise<ActionSuggestionReceipt>;
const SuggestionContext = createContext<{
  suggestion: Suggestion | null;
  actions: ActionSuggestions | null;
  onSend: ((prompt: string) => Promise<void>) | undefined;
  onExecute: ExecuteSuggestion | undefined;
  dismissed: ReadonlySet<string>;
  dismiss: (key: string) => void;
}>({
  suggestion: null,
  actions: null,
  onSend: undefined,
  onExecute: undefined,
  dismissed: new Set(),
  dismiss: () => {},
});

export function AppUpdateSuggestionProvider({
  suggestion,
  actions = null,
  onSend,
  onExecute,
  children,
}: {
  suggestion: Suggestion | null;
  actions?: ActionSuggestions | null;
  onSend: ((prompt: string) => Promise<void>) | undefined;
  onExecute?: ExecuteSuggestion | undefined;
  children: ReactNode;
}) {
  const [dismissed, setDismissed] = useState<ReadonlySet<string>>(() => new Set());
  const dismiss = (key: string) =>
    setDismissed((previous) => new Set([...previous, key].slice(-128)));
  return (
    <SuggestionContext value={{ suggestion, actions, onSend, onExecute, dismissed, dismiss }}>
      {children}
    </SuggestionContext>
  );
}

export function AppUpdateSuggestion({ messageId }: { messageId: string }) {
  const { suggestion, actions, onSend, onExecute, dismissed, dismiss } = use(SuggestionContext);
  if (actions?.messageId === messageId && onExecute) {
    return (
      <div className="mt-3 flex max-w-full flex-col items-start gap-2">
        {actions.suggestions
          .filter((action) => !dismissed.has(`${actions.runId}:${action.appId}:${action.id}`))
          .map((action) => (
            <ActionSuggestionChip
              key={`${actions.runId}:${action.appId}:${action.id}`}
              suggestion={action}
              onExecute={onExecute}
              onDismiss={() => dismiss(`${actions.runId}:${action.appId}:${action.id}`)}
            />
          ))}
      </div>
    );
  }
  if (!suggestion || suggestion.messageId !== messageId || !onSend) return null;
  if (dismissed.has(messageId)) return null;
  return (
    <SuggestionChip
      key={messageId}
      suggestion={suggestion}
      onSend={onSend}
      onDismiss={() => dismiss(messageId)}
    />
  );
}

function SuggestionChip({
  suggestion,
  onSend,
  onDismiss,
}: {
  suggestion: Suggestion;
  onSend: (prompt: string) => Promise<void>;
  onDismiss: () => void;
}) {
  const [sent, setSent] = useState(false);
  const inFlight = useRef(false);
  const [error, setError] = useState<string | null>(null);
  if (sent) return null;
  return (
    <div className="mt-3 max-w-full">
      <div className="flex max-w-full items-start gap-1">
        <div className="min-w-0 max-w-full">
          <Button
            variant="outline"
            size="sm-multiline"
            onClick={async () => {
              if (inFlight.current) return;
              inFlight.current = true;
              setSent(true);
              setError(null);
              await onSend(suggestion.prompt).then(onDismiss, () => {
                inFlight.current = false;
                setSent(false);
                setError("Could not send. Try again.");
              });
            }}
          >
            <PlusIcon aria-hidden="true" />
            <span className="min-w-0 text-left wrap-break-word">{suggestion.label}</span>
          </Button>
        </div>
        <Button
          variant="ghost"
          size="icon-xs"
          aria-label={`Dismiss ${suggestion.label}`}
          onClick={onDismiss}
        >
          <XIcon aria-hidden="true" />
        </Button>
      </div>
      {error ? (
        <p role="alert" className="mt-1 text-xs text-destructive">
          {error}
        </p>
      ) : null}
    </div>
  );
}

function ActionSuggestionChip({
  suggestion,
  onExecute,
  onDismiss,
}: {
  suggestion: ActionSuggestion;
  onExecute: ExecuteSuggestion;
  onDismiss: () => void;
}) {
  const [pending, setPending] = useState(false);
  const [receipt, setReceipt] = useState<ActionSuggestionReceipt | null>(null);
  const [error, setError] = useState<string | null>(null);
  const inFlight = useRef(false);
  if (receipt) {
    return (
      <p role="status" className="text-xs text-muted-foreground">
        {receipt.outcome === "action-completed"
          ? "Action completed."
          : receipt.outcome === "customization-started"
            ? "Customization preview started."
            : receipt.outcome === "app-creation-started"
              ? "App creation started."
              : "Continue in the creation workspace."}
      </p>
    );
  }
  return (
    <div className="max-w-full">
      <div className="flex max-w-full items-start gap-1">
        <div className="min-w-0 max-w-full">
          <Button
            variant="outline"
            size="sm-multiline"
            disabled={pending}
            title={suggestion.rationale}
            onClick={async () => {
              if (inFlight.current) return;
              inFlight.current = true;
              setPending(true);
              setError(null);
              await onExecute(suggestion).then(
                (result) => {
                  if (result.suggestionId === suggestion.id) setReceipt(result);
                  else
                    setError(
                      "The app returned a different suggestion receipt. Refresh before trying again.",
                    );
                },
                (cause: unknown) => {
                  setError(
                    cause instanceof Error
                      ? cause.message
                      : "Could not run this suggestion. Try again.",
                  );
                  inFlight.current = false;
                },
              );
              setPending(false);
            }}
          >
            <PlusIcon aria-hidden="true" />
            <span className="min-w-0 text-left wrap-break-word">
              {pending ? "Opening…" : suggestion.label}
            </span>
          </Button>
        </div>
        <Button
          variant="ghost"
          size="icon-xs"
          disabled={pending}
          aria-label={`Dismiss ${suggestion.label}`}
          onClick={onDismiss}
        >
          <XIcon aria-hidden="true" />
        </Button>
      </div>
      {error ? (
        <p role="alert" className="mt-1 text-xs text-destructive">
          {error}
        </p>
      ) : null}
    </div>
  );
}
