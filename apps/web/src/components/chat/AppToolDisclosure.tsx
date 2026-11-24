import type { describeAppTool } from "@t3tools/client-runtime/app-action-approval";
import { T } from "gt-react";
import { useId, useState, type ReactNode } from "react";
import { Button } from "../ui/button";

export function AppToolDisclosure({
  summary,
  showTitle = true,
  children,
}: {
  readonly summary: NonNullable<ReturnType<typeof describeAppTool>>;
  readonly showTitle?: boolean;
  readonly children: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const detailsId = useId();
  return (
    <div
      role={showTitle ? "group" : undefined}
      aria-label={showTitle ? summary.title : undefined}
      className="space-y-1 text-sm"
    >
      {showTitle ? <p className="text-secondary-label">{summary.title}</p> : null}
      {summary.outcome ? <p className="text-muted-foreground">{summary.outcome}</p> : null}
      <Button
        size="xs"
        variant="ghost"
        aria-expanded={open}
        aria-controls={detailsId}
        onClick={() => setOpen(!open)}
      >
        <T>Details</T>
      </Button>
      {open ? <div id={detailsId}>{children}</div> : null}
    </div>
  );
}
