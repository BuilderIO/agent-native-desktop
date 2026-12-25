import { packageForPatch } from "@agent-native/shell/sourcePackages";
import { useGT } from "gt-react";
import { ModCard } from "./ModCard";
import { Button } from "../ui/button";
import { ModScreenshot, type ModCapture } from "./ModScreenshot";
import {
  InstalledModChat,
  ReviewedAction,
  ReviewedButton,
  useFirstSetupNote,
  useReviewedError,
  useReviewedAction,
} from "./ReviewedAction";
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
    packageForPatch(appId, digest)?.id ?? capture ?? (kind && kind !== "custom" ? kind : id);
  return { item, kind, capture, summary, promoId };
}

export function reviewedCardProps(item: ReviewedMod) {
  return {
    promoId: sidebarListing(item).promoId,
    compact: item.installed || !!item.reopenRequired,
  };
}

export function ReviewedCard({
  item,
  mods,
  batchRow = false,
  appName,
  onDetail,
}: {
  item: ReviewedMod;
  mods: ReviewedMods;
  batchRow?: boolean;
  appName?: string | undefined;
  onDetail?: (() => void) | undefined;
}) {
  const listing = sidebarListing(item);
  const setupNote = useFirstSetupNote(item);
  return (
    <ModCard
      name={item.name}
      appName={appName}
      batchRow={batchRow}
      onDetail={onDetail}
      fallbackGallery={listing.capture && <ModScreenshot id={listing.capture} name={item.name} />}
      summary={listing.summary}
      appId={item.appId}
      promoId={listing.promoId}
      compact={item.installed || !!item.reopenRequired}
      action={<ReviewedAction item={item} controller={mods} />}
      setupNote={setupNote}
    >
      <ReviewedModDetails listing={listing} />
    </ModCard>
  );
}

function InstallAction({
  action,
  item,
  mods,
  detail,
  hideReopen,
}: {
  action: NonNullable<ReturnType<typeof useReviewedAction>>;
  item: ReviewedMod;
  mods: ReviewedMods;
  detail: boolean;
  hideReopen: boolean;
}) {
  const gt = useGT();
  const blocked = !!item.disabledReason || !!mods.error;
  const disabled = blocked || mods.busy;
  if (!detail && action.remove && (action.ready || action.reopen))
    return <ReviewedAction item={item} controller={mods} hideReopen={hideReopen} />;
  return (
    <div
      role="status"
      className="flex flex-wrap items-center gap-2 text-xs font-medium text-muted-foreground"
    >
      {action.ready ? (
        <InstalledMod />
      ) : action.reopen && hideReopen ? null : (
        <ReviewedButton item={item} action={action} />
      )}
      {item.installed && !action.pending && <InstalledModChat item={item} />}
      {!action.pending && (
        <>
          {detail && action.rollback && (
            <Button
              size="sm-pill"
              variant="secondary"
              disabled={disabled}
              onClick={action.rollback.onSelect}
            >
              {action.rollback.label}
            </Button>
          )}
          {detail && action.remove && (
            <Button
              size="sm-pill"
              variant="outline"
              disabled={disabled}
              aria-label={gt`Remove ${{ name: item.name }}`}
              onClick={action.remove.onSelect}
            >
              {action.remove.label}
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
  hideReopen = false,
}: {
  listing: ReturnType<typeof sidebarListing>;
  mods: ReviewedMods;
  onSelect?: () => void;
  hideReopen?: boolean;
}) {
  const { item, summary, promoId } = listing;
  const reviewedAction = useReviewedAction(item, mods)!;
  const failure = useReviewedError(item);
  const error = reviewedAction.undoError ?? failure;
  const setupNote = useFirstSetupNote(item);
  const action = (
    <InstallAction
      action={reviewedAction}
      item={item}
      mods={mods}
      detail={!onSelect}
      hideReopen={hideReopen}
    />
  );
  return (
    <ModCard
      sidebar
      name={item.name}
      summary={summary}
      appId={item.appId}
      promoId={promoId}
      onDetail={onSelect}
      detailOnly={!onSelect}
      action={action}
      compact={!!item.reopenRequired}
      installedStatus={item.installed && action}
      setupNote={setupNote}
      error={error}
    >
      <ReviewedModDetails listing={listing} />
    </ModCard>
  );
}

function ReviewedModDetails({ listing }: { listing: ReturnType<typeof sidebarListing> }) {
  const { item, kind } = listing;
  return (
    <>
      {" "}
      {kind === "rows" && <T3ModComparison name={item.name} />}
      {kind && <StoreHighlights id={kind} />}
    </>
  );
}
