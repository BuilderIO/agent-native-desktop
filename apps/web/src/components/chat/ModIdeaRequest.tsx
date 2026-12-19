import { useGT } from "gt-react";
import { feedbackPreviewFields } from "@t3tools/client-runtime/feedback-request";
import { modIdeaBudget, modIdeaPreview, type AgentFeedbackModIdeaOffer } from "@t3tools/contracts";
import { useId, useRef, useState } from "react";
import { randomUUID } from "~/lib/utils";
import { Button } from "../ui/button";

/**
 * A person who wants a mod for something a public Store app refused to do writes one short idea,
 * sees the exact report, and chooses. Opening it sends nothing; the field starts empty and is never
 * filled from the chat.
 */
export function ModIdeaRequest(props: {
  /** Named by the server from its own record of the refusal. */
  readonly offer: AgentFeedbackModIdeaOffer;
  /**
   * Sends the idea through the feedback service, which rebuilds the report shown here. Never
   * called without Send. `requestId` changes with the draft, so only an identical repeat is
   * deduplicated. `sent` is false when the idea stayed on this machine.
   */
  readonly onSubmit: (request: {
    readonly requestId: string;
    readonly idea: string;
  }) => Promise<{ readonly sent: boolean }>;
  /** The person chose to stop being offered this. */
  readonly onOptOut: () => void;
}) {
  const { offer } = props;
  const gt = useGT();
  const id = useId();
  const [open, setOpen] = useState(false);
  const [idea, setIdea] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [outcome, setOutcome] = useState<"sent" | "kept" | null>(null);
  const request = useRef({ id: "", idea: "" });
  // Two clicks can land before a render.
  const inFlight = useRef(false);
  const close = () => {
    // A send under way settles first, so Escape never makes it look cancelled.
    if (inFlight.current) return;
    setOpen(false);
    setIdea("");
    setError(null);
  };
  const preview = modIdeaPreview(offer.appName, idea);

  if (outcome) {
    return (
      <p role="status" className="mb-2 text-xs text-muted-foreground">
        {outcome === "sent"
          ? gt("Thanks. Your idea was sent.")
          : gt("Your idea was kept on this device and not sent.")}
      </p>
    );
  }

  if (!open) {
    return (
      <div className="mb-2 flex items-center gap-2 text-xs text-muted-foreground">
        <Button type="button" size="sm" variant="ghost-muted" onClick={() => setOpen(true)}>
          {gt("Want a mod for {app}? Tell us.", { app: offer.appName })}
        </Button>
        <Button type="button" size="sm" variant="ghost-muted" onClick={props.onOptOut}>
          {gt("Don't ask again")}
        </Button>
      </div>
    );
  }

  const send = async () => {
    if (!preview || inFlight.current) return;
    inFlight.current = true;
    setSubmitting(true);
    setError(null);
    if (request.current.idea !== idea) request.current = { id: randomUUID(), idea };
    await props
      .onSubmit({ requestId: request.current.id, idea })
      .then(
        (result) => setOutcome(result.sent ? "sent" : "kept"),
        (cause: unknown) =>
          setError(
            (cause as { reason?: unknown } | null)?.reason === "private_details"
              ? gt("The idea holds private details. Remove them and try again.")
              : gt("Could not send the idea. Try again."),
          ),
      )
      .finally(() => {
        inFlight.current = false;
        setSubmitting(false);
      });
  };

  return (
    <section
      data-ph-no-capture=""
      aria-label={gt("Request a mod")}
      className="mb-2 flex max-w-full min-w-0 flex-col gap-3 rounded-xl border border-border/60 bg-card p-4"
      onKeyDown={(event) => {
        if (event.key === "Escape") close();
      }}
    >
      <div className="flex flex-col gap-1">
        <h3 className="text-sm font-medium text-foreground">
          {gt("Request a mod for {app}", { app: offer.appName })}
        </h3>
        <p className="text-xs text-muted-foreground">
          {gt("Nothing is sent until you press Send. You'll review the report first.")}
        </p>
      </div>
      <label className="flex flex-col gap-1 text-sm text-foreground" htmlFor={`${id}-idea`}>
        {gt("Your idea, in a sentence")}
        <textarea
          id={`${id}-idea`}
          value={idea}
          rows={2}
          maxLength={modIdeaBudget(offer.appName)}
          disabled={submitting}
          onChange={(event) => setIdea(event.target.value)}
          className="resize-none rounded-md border border-border bg-background p-2 text-sm"
        />
      </label>
      {preview ? (
        <dl
          aria-label={gt("What would be sent")}
          className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-sm"
        >
          {feedbackPreviewFields(preview).map((field) => (
            <div key={field.label} className="contents">
              <dt className="text-muted-foreground">{field.label}</dt>
              <dd className="min-w-0 wrap-anywhere text-foreground">{field.value}</dd>
            </div>
          ))}
        </dl>
      ) : null}
      {error ? (
        <p role="alert" className="text-xs text-destructive">
          {error}
        </p>
      ) : null}
      <div className="flex items-center justify-end gap-2">
        <Button type="button" size="sm" variant="ghost-muted" disabled={submitting} onClick={close}>
          {gt("Don't send")}
        </Button>
        <Button
          type="button"
          size="sm"
          disabled={!preview || submitting}
          onClick={() => void send()}
        >
          {gt("Send")}
        </Button>
      </div>
    </section>
  );
}
