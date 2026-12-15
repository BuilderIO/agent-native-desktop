import { editorSourceById } from "@agent-native/shell/editorSources";
import { lazy, Suspense, useId } from "react";
import { useGT } from "gt-react";
import { requestConfirmDialog } from "~/confirmDialog";
import { Button, InlineButton } from "../ui/button";
import type { ReviewedMod, ReviewedMods } from "./useReviewedMods";

// Ordinary installs and the code viewer do not need the workspace and chat hooks.
const AdaptMod = lazy(async () => ({ default: (await import("./AdaptMod")).AdaptMod }));

export function AdaptationAction(props: { item: ReviewedMod; controller: ReviewedMods }) {
  if (!props.item.canAdapt) return null;
  return (
    <Suspense fallback={null}>
      <AdaptMod {...props} />
    </Suspense>
  );
}

export function useReviewedAction(item?: ReviewedMod, controller?: ReviewedMods) {
  const gt = useGT();
  if (!item || !controller) return;
  const { id, phase } = item;
  if (item.submitting) return { label: gt("Preparing…") };
  if (item.canAdapt) return { label: gt("Review changes") };
  if (phase === "failed" || phase === "cancelled")
    return { label: gt("Retry"), run: () => void controller.retry(id) };
  if (phase === "preparing" || phase === "waiting" || phase === "building") {
    if (item.operation === "remove") return { label: gt("Removing…"), pending: true };
    if (item.operation === "undo") return { label: gt("Undoing…"), pending: true };
    return { label: phase === "building" ? gt("Adding…") : gt("Preparing…"), pending: true };
  }
  if (item.installed) return { label: gt("Ready") };
  const install = async () => {
    // First setup downloads tools and source, so say why before anything downloads.
    if (item.setupGB) {
      const app = editorSourceById(item.appId)?.name ?? (item.appId === "t3" ? "T3" : item.appId);
      const confirmed = await requestConfirmDialog(
        gt(
          "Build {mod} on this Mac? {mod} changes how {app} itself works, and Desktop has no finished copy of it to download. Adding it downloads the {app} source code and any missing helper tools that turn that code into a working app, then builds the modified app on this Mac. First setup needs about {size} GB of free space. Your current {app} stays unchanged until the build finishes. Cancel now and nothing is downloaded.",
          { mod: item.name, app, size: item.setupGB },
        ),
      );
      if (!confirmed) return;
    }
    await controller.install([id]);
  };
  return { label: gt("Add"), run: () => void install() };
}

// Undo targets an app's entire last change, even when search hides some of its mods.
export function ReviewedGroupUndo({
  controller,
  appId,
  appName,
  hasVisibleMember,
}: {
  controller: ReviewedMods;
  appId: string;
  appName?: string;
  hasVisibleMember?: () => boolean;
}) {
  const gt = useGT();
  const scope = useId();
  const group = controller.items.filter((i) => i.appId === appId && i.canUndo);
  if (group.length < 2 || (hasVisibleMember && !hasVisibleMember())) return null;
  return (
    <div className="flex flex-wrap items-center gap-3 rounded-xl bg-muted/50 px-4 py-3 text-sm">
      <span id={scope} className="min-w-0 flex-1 basis-48 wrap-anywhere">
        {appName && <span className="mr-2 font-medium">{appName}</span>}
        {group.map((item) => item.name).join(", ")}
      </span>
      <Button
        size="sm"
        variant="outline"
        aria-describedby={scope}
        disabled={controller.busy || group.some((item) => !!item.disabledReason)}
        onClick={() => void controller.undo(appId)}
      >
        {gt("Undo last change")}
      </Button>
    </div>
  );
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
  const singleUndo =
    item.canUndo &&
    !controller.items.some((i) => i.appId === item.appId && i.canUndo && i.id !== item.id);
  const disabled = controller.busy || !!item.disabledReason;
  const error = item.disabledReason ?? item.error ?? controller.error;
  return (
    <div
      className={`flex min-w-0 flex-wrap items-center gap-2 text-xs text-muted-foreground empty:hidden ${item.canAdapt || error ? "basis-full" : "justify-end"}`}
      role="status"
    >
      <AdaptationAction item={item} controller={controller} />
      {error ? <span className="wrap-anywhere text-destructive">{error}</span> : null}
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
      ) : singleUndo ? (
        <InlineButton disabled={disabled} onClick={() => void controller.undo(item.appId)}>
          {gt("Undo")}
        </InlineButton>
      ) : null}
      {item.installed && !action.pending ? (
        <InlineButton
          aria-label={gt("Remove {name}", { name: item.name })}
          disabled={disabled}
          onClick={() => void controller.remove(item.id)}
        >
          {gt("Remove")}
        </InlineButton>
      ) : null}
    </div>
  );
}
