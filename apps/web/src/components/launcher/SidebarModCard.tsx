import { useGT } from "gt-react";
import { ModCard } from "./ModCard";
import { Button } from "../ui/button";
import { type ModCapture } from "./ModScreenshot";
import { ReviewedButton, useReviewedError, useReviewedAction } from "./ReviewedAction";
import { reviewedEditorIdea } from "./reviewedEditorIdea";
import { StoreHighlights } from "./StoreHighlights";
import { artworkForDigest, InstalledMod, T3ModComparison } from "./T3ModCard";
import { summaryFor } from "./storeDescriptions";
import type { ReviewedMod, ReviewedMods } from "./useReviewedMods";

export function sidebarListing(item: ReviewedMod) {
  const { id, appId } = item;
  const digest = id.slice(appId.length + 1);
  const kind = appId === "t3" ? artworkForDigest(digest) : null;
  const idea = reviewedEditorIdea(appId, id);
  const capture: ModCapture | undefined =
    kind === "simple-sidebar" ||
    kind === "browser-element-picker" ||
    kind === "sidebar" ||
    kind === "inbox"
      ? kind
      : idea && "capture" in idea
        ? idea.capture
        : undefined;
  const summary = (kind && summaryFor(kind)) || item.description;
  const promoId =
    capture ??
    (kind && kind !== "custom"
      ? kind
      : idea
        ? ((
            {
              excalidraw: "excalidraw-dark",
              opencode: "opencode-review",
              posthog: "posthog-dense",
            } as Record<string, string>
          )[appId] ?? appId)
        : id);
  return { item, kind, capture, summary, promoId };
}

function InstallAction({
  item,
  mods,
  detail,
}: {
  item: ReviewedMod;
  mods: ReviewedMods;
  detail: boolean;
}) {
  const gt = useGT();
  const action = useReviewedAction(item, mods)!;
  const undo =
    item.appId !== "t3" &&
    item.canUndo &&
    !mods.items.some(
      (other) => other.appId === item.appId && other.id !== item.id && other.canUndo,
    );
  const blocked = !!item.disabledReason || !!mods.error;
  const disabled = blocked || mods.busy;
  return (
    <div
      role="status"
      className="flex flex-wrap items-center gap-2 text-xs font-medium text-muted-foreground"
    >
      {action.ready ? <InstalledMod /> : <ReviewedButton item={item} action={action} />}
      {!action.pending && !action.adapt && (
        <>
          {detail && undo && (
            <Button
              size="sm-pill"
              variant="secondary"
              disabled={disabled}
              onClick={() => void mods.undo(item.appId)}
            >
              {gt("Undo")}
            </Button>
          )}
          {detail && item.installed && (
            <Button
              size="sm-pill"
              variant="outline"
              disabled={disabled}
              aria-label={gt("Remove {name}", { name: item.name })}
              onClick={() => void mods.remove(item.id)}
            >
              {gt("Remove")}
            </Button>
          )}
        </>
      )}
    </div>
  );
}

export function SidebarModCard({
  listing,
  mods,
  onSelect,
}: {
  listing: ReturnType<typeof sidebarListing>;
  mods: ReviewedMods;
  onSelect?: () => void;
}) {
  const { item, summary, promoId } = listing;
  const error = useReviewedError(item);
  const action = <InstallAction item={item} mods={mods} detail={!onSelect} />;
  return (
    <ModCard
      name={item.name}
      summary={summary}
      promoId={promoId}
      onDetail={onSelect}
      detailOnly={!onSelect}
      action={action}
      installedStatus={item.installed && action}
      error={error}
    >
      <ReviewedModDetails listing={listing} />
    </ModCard>
  );
}

export function ReviewedModDetails({ listing }: { listing: ReturnType<typeof sidebarListing> }) {
  const { item, kind } = listing;
  return (
    <>
      {" "}
      {kind === "rows" && <T3ModComparison name={item.name} />}
      {kind && <StoreHighlights id={kind} />}
    </>
  );
}
