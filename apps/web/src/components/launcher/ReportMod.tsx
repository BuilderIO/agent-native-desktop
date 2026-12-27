import { useGT } from "gt-react";
import { useState } from "react";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { source } from "./sourceClient";

export function ReportMod({ repo, revision }: { repo: string; revision: string }) {
  const gt = useGT();
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState("");
  const [state, setState] = useState<"idle" | "sending" | "sent" | "failed">("idle");
  if (state === "sent")
    return <span role="status" className="text-xs text-muted-foreground">{gt`Report sent.`}</span>;
  if (!open)
    return (
      <Button size="xs" variant="ghost-muted" onClick={() => setOpen(true)}>
        {gt`Report`}
      </Button>
    );
  return (
    <form
      className="flex w-full flex-wrap items-center gap-2"
      onSubmit={(event) => {
        event.preventDefault();
        if (!reason.trim()) return;
        setState("sending");
        void source({ action: "modReport", repo, revision, reason }).then(
          () => setState("sent"),
          () => setState("failed"),
        );
      }}
    >
      <Input
        autoFocus
        size="sm"
        className="min-w-40 flex-1"
        aria-label={gt`What is wrong with this mod?`}
        placeholder={gt`What is wrong with this mod?`}
        maxLength={500}
        value={reason}
        onChange={(event) => setReason(event.currentTarget.value)}
      />
      <Button size="sm" type="submit" disabled={!reason.trim() || state === "sending"}>
        {gt`Send report`}
      </Button>
      <Button size="sm" type="button" variant="ghost" onClick={() => setOpen(false)}>
        {gt`Cancel`}
      </Button>
      {state === "failed" && (
        <p role="alert" className="w-full text-xs text-destructive">
          {gt`Could not send your report. Check your connection and try again.`}
        </p>
      )}
    </form>
  );
}
