import { AdaptMod } from "./AdaptMod";
import { useGT } from "gt-react";
import { Button, InlineButton } from "../ui/button";
import type { ReviewedMod, ReviewedMods } from "./useReviewedMods";

export function useReviewedAction(item?: ReviewedMod, controller?: ReviewedMods) {
  const gt = useGT();
  if (!item || !controller) return;
  const { id, phase } = item;
  if (item.canAdapt) return { label: gt("Review changes") };
  if (phase === "failed" || phase === "cancelled")
    return { label: gt("Retry"), run: () => void controller.retry(id) };
  if (phase === "preparing" || phase === "waiting" || phase === "building")
    return { label: phase === "building" ? gt("Adding…") : gt("Preparing…"), pending: true };
  if (item.installed) return { label: gt("Ready") };
  return { label: gt("Add"), run: () => void controller.install([id]) };
}

export function ReviewedAction({
  item,
  controller,
  footer = false,
}: {
  item: ReviewedMod;
  controller: ReviewedMods;
  footer?: boolean;
}) {
  const gt = useGT();
  const action = useReviewedAction(item, controller)!;
  const error = item.disabledReason ?? item.error ?? controller.error;
  return (
    <div
      className="flex flex-wrap items-center justify-end gap-2 text-xs text-muted-foreground"
      role="status"
    >
      {item.canAdapt && <AdaptMod item={item} controller={controller} />}
      {error ? <span className="max-w-52 text-destructive">{error}</span> : null}
      {item.setupGB && !action.pending ? <span>~{item.setupGB} GB</span> : null}
      {!footer &&
        !item.canAdapt &&
        (action.run ? (
          <Button
            size="sm-pill"
            variant="secondary"
            aria-label={action.label + " " + item.name}
            disabled={!!item.disabledReason}
            onClick={action.run}
          >
            {action.label}
          </Button>
        ) : (
          <span>{action.label}</span>
        ))}
      {action.pending ? (
        <InlineButton onClick={() => void controller.cancel(item.id)}>{gt("Cancel")}</InlineButton>
      ) : item.canUndo ? (
        <InlineButton onClick={() => void controller.undo(item.appId)}>{gt("Undo")}</InlineButton>
      ) : null}
      {item.installed && !action.pending ? (
        <InlineButton onClick={() => void controller.remove(item.id)}>{gt("Remove")}</InlineButton>
      ) : null}
    </div>
  );
}
