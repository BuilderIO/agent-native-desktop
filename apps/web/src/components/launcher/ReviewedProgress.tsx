import { useGT } from "gt-react";
import { XIcon } from "lucide-react";
import { observeVisibleAnimation } from "~/lib/visibleAnimation";
import { Button } from "../ui/button";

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
    <span className="inline-grid h-8 min-w-14 shrink-0 place-items-center sm:h-7">
      <span
        role="progressbar"
        aria-label={status}
        className="pointer-events-none relative z-10 col-start-1 row-start-1"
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
          className="group col-start-1 row-start-1"
          aria-label={cancel}
          onClick={(event) => {
            if (event.detail < 2) onCancel();
          }}
        >
          <XIcon
            aria-hidden
            className="size-3.5 opacity-0 group-hover:opacity-100 group-focus-visible:opacity-100 pointer-coarse:opacity-100 motion-safe:transition-opacity"
          />
        </Button>
      )}
    </span>
  );
}
