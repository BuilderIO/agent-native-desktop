import { useGT } from "gt-react";
import { useId, useState } from "react";
import { Button } from "../ui/button";
import { Popover, PopoverPopup, PopoverTrigger } from "../ui/popover";
import { Textarea } from "../ui/textarea";
import { source } from "./sourceClient";

type Target = { revision: string } & ({ id: string } | { repo: string; receiptId?: string });
export function ReportListing(target: Target) {
  const gt = useGT();
  const field = useId();
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState("");
  const [state, setState] = useState<"idle" | "sending" | "sent" | "failed">("idle");
  const label =
    "id" in target ? gt`What is wrong with this app?` : gt`What is wrong with this mod?`;
  if (state === "sent")
    return <span role="status" className="text-xs text-muted-foreground">{gt`Report sent.`}</span>;
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        render={<Button size="xs" variant="ghost-muted" />}
      >{gt`Report`}</PopoverTrigger>
      <PopoverPopup width="sm" side="top" align="start" aria-label={label} touchBackdrop>
        <form
          className="flex flex-col gap-3"
          onSubmit={(event) => {
            event.preventDefault();
            const trimmed = reason.trim();
            if (!trimmed || state === "sending") return;
            setState("sending");
            void source({
              ...target,
              action: "id" in target ? "communityReport" : "modReport",
              reason: trimmed,
            }).then(
              () => setState("sent"),
              () => setState("failed"),
            );
          }}
        >
          <label className="text-sm font-medium" htmlFor={field}>
            {label}
          </label>
          <Textarea
            id={field}
            autoFocus
            rows={3}
            size="sm"
            maxLength={500}
            value={reason}
            onChange={(event) => setReason(event.currentTarget.value)}
          />
          {state === "failed" && (
            <p
              role="alert"
              className="text-xs text-destructive"
            >{gt`Could not send your report. Check your connection and try again.`}</p>
          )}
          <div className="flex justify-end gap-2">
            <Button
              size="sm"
              type="button"
              variant="ghost"
              onClick={() => setOpen(false)}
            >{gt`Cancel`}</Button>
            <Button
              size="sm"
              type="submit"
              disabled={!reason.trim() || state === "sending"}
            >{gt`Send report`}</Button>
          </div>
        </form>
      </PopoverPopup>
    </Popover>
  );
}
