import { editorSourceById } from "@agent-native/shell/editorSources";
import { useGT } from "gt-react";
import { ChevronRightIcon } from "lucide-react";
import { Button, InlineButton } from "../ui/button";
import { ModCover, ModScreenshot, type ModCapture } from "./ModScreenshot";
import { AdaptationAction, useReviewedAction } from "./ReviewedAction";
import { editorPatchIdea } from "./SourceModIdeas";
import { StoreHighlights } from "./StoreHighlights";
import { guestCrops, StoreModArt } from "./StoreModArt";
import { artworkForDigest, InstalledMod, T3ModArtwork, T3ModComparison } from "./T3ModCard";
import { summaryFor } from "./storeDescriptions";
import type { ReviewedMod, ReviewedMods } from "./useReviewedMods";

export function sidebarListing(item: ReviewedMod) {
  const { id, appId } = item;
  const digest = id.slice(appId.length + 1);
  const kind = appId === "t3" ? artworkForDigest(digest) : null;
  const spec = editorSourceById(appId);
  const idea =
    spec?.reviewedPatchSha256 === digest
      ? editorPatchIdea(appId)
      : spec?.additionalReviewedPatches?.some((patch) => patch.sha256 === digest)
        ? editorPatchIdea(appId, digest)
        : null;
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
  return { item, kind, capture, summary };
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
  const retry = item.phase === "failed" || item.phase === "cancelled";
  const undo =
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
      {item.submitting || action.pending ? (
        <>
          <span>{item.phase === "waiting" ? gt("Queued") : action.label}</span>
          {action.pending && (
            <InlineButton
              aria-label={gt("Cancel {name}", { name: item.name })}
              onClick={() => void mods.cancel(item.id)}
            >
              {gt("Cancel")}
            </InlineButton>
          )}
        </>
      ) : item.canAdapt ? null : action.run ? (
        <Button
          size="sm-pill"
          className="min-w-14"
          variant={retry ? "outline" : "default"}
          disabled={blocked || (retry && (!mods.canRetry || mods.busy))}
          aria-label={
            retry ? gt("Retry {name}", { name: item.name }) : gt("Get {name}", { name: item.name })
          }
          onClick={action.run}
        >
          {retry ? gt("Retry") : gt("Get")}
        </Button>
      ) : item.installed ? (
        <InstalledMod />
      ) : null}
      {!action.pending && !item.submitting && (
        <>
          {undo && (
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
  const gt = useGT();
  const { item, kind, capture, summary } = listing;
  const icon = kind && !capture ? <T3ModArtwork kind={kind} /> : null;
  return (
    <article aria-label={item.name} className="min-w-0 space-y-2.5">
      {onSelect && capture && (
        <button
          type="button"
          aria-label={gt("View {name}", { name: item.name })}
          className="group block w-full cursor-pointer rounded-xl focus-visible:inset-ring-2 focus-visible:inset-ring-ring"
          onClick={onSelect}
        >
          <ModCover id={capture} compact />
        </button>
      )}
      <div className="flex flex-wrap items-center gap-2">
        {onSelect ? (
          <button
            type="button"
            className="group flex min-w-0 flex-1 basis-32 cursor-pointer items-center gap-2 rounded-lg text-start focus-visible:inset-ring-2 focus-visible:inset-ring-ring"
            onClick={onSelect}
            aria-label={item.name}
          >
            {icon}
            <span className="font-semibold tracking-tight wrap-anywhere group-hover:underline">
              {item.name}
            </span>
            <ChevronRightIcon className="size-3.5 shrink-0 text-muted-foreground" />
          </button>
        ) : (
          <h3 className="flex flex-1 basis-36 items-center gap-2 text-base font-semibold tracking-tight wrap-anywhere">
            {icon}
            {item.name}
          </h3>
        )}
        <InstallAction item={item} mods={mods} detail={!onSelect} />
      </div>
      <p className="text-sm leading-5 wrap-anywhere text-muted-foreground">{summary}</p>
      {!onSelect &&
        item.setupGB &&
        !item.installed &&
        item.phase === "idle" &&
        !item.submitting && (
          <p className="text-xs text-muted-foreground">
            {gt("First setup needs about {size} GB of free space.", { size: item.setupGB })}
          </p>
        )}
      {item.error && (
        <p role="alert" className="text-xs wrap-anywhere text-destructive">
          {item.error}
        </p>
      )}
      {item.disabledReason && (
        <p className="text-xs wrap-anywhere text-muted-foreground">{item.disabledReason}</p>
      )}
      <AdaptationAction item={item} controller={mods} />
      {!onSelect && (
        <>
          {kind && guestCrops.has(kind) ? (
            <StoreModArt modId={kind} name={item.name} detail />
          ) : capture ? (
            <ModScreenshot id={capture} name={item.name} />
          ) : kind === "rows" ? (
            <T3ModComparison name={item.name} />
          ) : null}
          {capture === "figcraft-classic" && (
            <p className="text-sm leading-relaxed">
              {gt(
                "Find Classic tools under View → Panels. On narrow canvases, the toolbar stays at the bottom.",
              )}
            </p>
          )}
          {capture === "excalidraw-code" && (
            <p className="text-sm leading-relaxed">
              {gt(
                "Choose Code window, paste your code and pick a language. Double-click the block to edit it again.",
              )}
            </p>
          )}
          {capture === "photocraft-history" && (
            <p className="text-sm leading-relaxed">
              {gt(
                "Pin a state in History, then drag the divider to compare it with your current image.",
              )}
            </p>
          )}
          {kind && item.description !== summary && (
            <p className="text-sm leading-relaxed wrap-anywhere">{item.description}</p>
          )}
          {kind && <StoreHighlights id={kind} />}
        </>
      )}
    </article>
  );
}
