import { useGT } from "gt-react";
import { ChevronLeftIcon } from "lucide-react";
import { useState, type ReactNode } from "react";
import { Button } from "../ui/button";
import { ModAction, ModListing } from "./ModListing";
import { ReviewedProgress } from "./ReviewedProgress";

type ModCardProps = {
  name: string;
  summary: string;
  icon: ReactNode;
  error?: string | undefined;
  children?: ReactNode;
  onDetail?: (() => void) | undefined;
} & (
  | { action: ReactNode }
  | {
      installed: boolean;
      pending?: boolean | undefined;
      disabled?: boolean | undefined;
      onGet: () => void;
      onRemove?: (() => void) | undefined;
      onCancel?: (() => void) | undefined;
    }
);

export function ModCard(props: ModCardProps) {
  const gt = useGT();
  const [detail, setDetail] = useState(false);
  const { name, summary, icon, children, error, onDetail } = props;
  const action =
    "action" in props ? (
      props.action
    ) : props.pending ? (
      <ReviewedProgress
        name={name}
        label={props.installed ? gt("Removing…") : gt("Installing…")}
        onCancel={props.onCancel}
      />
    ) : props.installed && !props.onRemove ? (
      <span className="text-xs font-medium text-muted-foreground">{gt("Installed")}</span>
    ) : (
      <ModAction
        name={name}
        installed={props.installed}
        disabled={!!props.disabled}
        onChange={(enable) => (enable ? props.onGet() : props.onRemove?.())}
      />
    );
  return (
    <div className="min-w-0">
      {detail ? (
        <article aria-label={name} className="min-w-0 space-y-3 py-3">
          <Button size="sm" variant="ghost" onClick={() => setDetail(false)}>
            <ChevronLeftIcon />
            {gt("Back to mods")}
          </Button>
          <div className="flex flex-wrap items-center gap-3">
            {icon}
            <h3 className="min-w-0 flex-1 text-base font-semibold tracking-tight wrap-anywhere">
              {name}
            </h3>
            {action}
          </div>
          <p className="text-sm leading-relaxed wrap-anywhere text-muted-foreground">{summary}</p>
          {children}
        </article>
      ) : (
        <ModListing
          name={name}
          summary={summary}
          icon={icon}
          action={action}
          onSelect={onDetail ?? (() => setDetail(true))}
        />
      )}
      {error && (
        <p role="alert" className="pb-3 text-xs wrap-anywhere text-destructive">
          {error}
        </p>
      )}
    </div>
  );
}
