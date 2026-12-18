import { useGT } from "gt-react";
import type { ScopedThreadRef } from "@t3tools/contracts";
import { useQuietThreadShell } from "~/state/entities";
import { XIcon } from "lucide-react";
import { observeVisibleAnimation } from "~/lib/visibleAnimation";
import { Button } from "../ui/button";

/** The Store and the conversation follow the same agent, including requests for input. */
export function useRepairPhase(chat: ScopedThreadRef | undefined, applying: boolean) {
  const gt = useGT();
  const shell = useQuietThreadShell(chat ?? null);
  if (!chat) return;
  if (shell?.hasPendingApprovals) return gt("Waiting for approval");
  if (shell?.hasPendingUserInput) return gt("Waiting for your answer");
  return applying ? gt("Applying the fix") : gt("Resolving conflict with agent");
}

export function ReviewedProgress({
  label,
  name,
  onCancel,
}: {
  label: string;
  name: string;
  onCancel?: (() => void) | undefined;
}) {
  const gt = useGT();
  const status = gt("{action} {name}", { action: label, name });
  const cancel = gt("Cancel {name}", { name });
  return (
    <span className="group/progress inline-grid h-8 min-w-14 shrink-0 place-items-center sm:h-7">
      <span
        role="progressbar"
        aria-label={status}
        className={`pointer-events-none relative z-10 col-start-1 row-start-1 ${onCancel ? "motion-safe:transition-opacity group-hover/progress:opacity-0 group-focus-within/progress:opacity-0" : ""}`}
      >
        <svg
          aria-hidden
          ref={observeVisibleAnimation}
          className="size-6 motion-safe:visible-animate-spin"
          viewBox="0 0 28 28"
          fill="none"
          stroke="currentColor"
          strokeWidth="2.5"
        >
          <circle cx="14" cy="14" r="11.5" opacity=".2" />
          <circle cx="14" cy="14" r="11.5" strokeLinecap="round" strokeDasharray="24 73" />
        </svg>
      </span>
      {onCancel && (
        <Button
          variant="ghost"
          size="icon-sm-pill"
          className="col-start-1 row-start-1"
          aria-label={cancel}
          title={cancel}
          onClick={(event) => {
            if (event.detail < 2) onCancel();
          }}
        >
          <XIcon
            aria-hidden
            className="size-3.5 opacity-0 group-hover/progress:opacity-100 group-focus-within/progress:opacity-100 pointer-coarse:opacity-100 motion-safe:transition-opacity"
          />
        </Button>
      )}
    </span>
  );
}
