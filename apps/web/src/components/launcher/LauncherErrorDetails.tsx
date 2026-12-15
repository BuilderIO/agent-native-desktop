import { useGT, msg } from "gt-react";
import { CheckIcon, CopyIcon } from "lucide-react";
import { useCopyToClipboard } from "~/hooks/useCopyToClipboard";
import { Button } from "../ui/button";

/** Expandable, host-scrubbed failure detail with a help draft that holds only that detail. */
export function LauncherErrorDetails({
  summary,
  detail,
  subject,
}: {
  summary: string;
  detail: string;
  subject: string;
}) {
  const gt = useGT();
  const { copyToClipboard, isCopied } = useCopyToClipboard({
    timeout: 1500,
    target: {
      target: "help draft",
      unavailableMessage: msg("Clipboard API is unavailable while copying help draft."),
      failureMessage: msg("Failed to copy help draft to the clipboard."),
    },
  });
  if (!detail) return null;
  const draft = [
    gt("{app} did not start.", { app: subject }),
    summary,
    "",
    gt("Details:"),
    detail,
  ].join("\n");
  return (
    <details className="text-xs">
      <summary className="cursor-pointer font-medium">{gt("Show details")}</summary>
      <pre className="mt-2 max-h-40 overflow-auto rounded-md bg-muted p-2 font-mono break-words whitespace-pre-wrap text-muted-foreground select-text">
        {detail}
      </pre>
      <Button
        className="mt-2"
        size="xs"
        variant="outline"
        onClick={() => copyToClipboard(draft, undefined)}
      >
        {isCopied ? <CheckIcon /> : <CopyIcon />}
        {isCopied ? gt("Copied") : gt("Copy help draft")}
      </Button>
    </details>
  );
}
