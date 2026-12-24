import { StoreVideo, type StoreClip } from "./StoreVideo";
import { StoreTitle } from "./StoreTitle";
import styles from "./launcher-art.module.css";
import { StoreHighlights } from "./StoreHighlights";
import { useGT } from "gt-react";
import { ChevronLeftIcon, ChevronRightIcon, Maximize2Icon } from "lucide-react";
import { useState, type ReactNode } from "react";
import { cn } from "~/lib/utils";
import { Button } from "../ui/button";
import { Dialog, DialogPopup, DialogTitle, DialogTrigger } from "../ui/dialog";
import { descriptionFor } from "./storeDescriptions";
import clipsChapters from "./mod-promo/clips-copy-chapters-preview-1.webp";
import clipsLoop from "./mod-promo/clips-loop-selection-preview-1.webp";
import remapDetail from "../../../../../agent-native/upstream/mods/openpencil/openpencil-remap-fonts/assets/preview-1.webp";
import remapPage from "../../../../../agent-native/upstream/mods/openpencil/openpencil-remap-fonts/assets/preview-2.webp";
import mentionReply from "../../../../../agent-native/upstream/mods/univer/univer-agent-mentions/assets/preview-1.webp";
import mentionQuestion from "../../../../../agent-native/upstream/mods/univer/univer-agent-mentions/assets/preview-2.webp";
import auditorDetail from "../../../../../agent-native/upstream/mods/univer/univer-formula-auditor/assets/preview-1.webp";
import auditorSheet from "../../../../../agent-native/upstream/mods/univer/univer-formula-auditor/assets/preview-2.webp";
import zoomClicks1 from "../../../../../agent-native/upstream/mods/hyperframes/hyperframes-zoom-clicks/assets/preview-1.webp";
import zoomClicks2 from "../../../../../agent-native/upstream/mods/hyperframes/hyperframes-zoom-clicks/assets/preview-2.webp";
import chapters1 from "../../../../../agent-native/upstream/mods/hyperframes/hyperframes-copy-chapters/assets/preview-1.webp";
import narrationDetail from "../../../../../agent-native/upstream/mods/hyperframes/hyperframes-narration/assets/preview-1.webp";
import narrationStudio from "../../../../../agent-native/upstream/mods/hyperframes/hyperframes-narration/assets/preview-2.webp";
import unpivotDetail from "../../../../../agent-native/upstream/mods/univer/univer-unpivot-columns/assets/preview-1.webp";
import unpivotSheet from "../../../../../agent-native/upstream/mods/univer/univer-unpivot-columns/assets/preview-2.webp";
import matchNamesDetail from "../../../../../agent-native/upstream/mods/univer/univer-match-names/assets/preview-1.webp";
import matchNamesSheet from "../../../../../agent-native/upstream/mods/univer/univer-match-names/assets/preview-2.webp";
import univerCompareSheets1 from "../../../../../agent-native/upstream/mods/univer/univer-compare-sheets/assets/preview-1.webp";
import univerCompareSheets2 from "../../../../../agent-native/upstream/mods/univer/univer-compare-sheets/assets/preview-2.webp";
import univerSplitRows1 from "../../../../../agent-native/upstream/mods/univer/univer-split-rows/assets/preview-1.webp";
import univerQuickPivot1 from "../../../../../agent-native/upstream/mods/univer/univer-quick-pivot/assets/preview-1.webp";
import univerKeepLatest1 from "../../../../../agent-native/upstream/mods/univer/univer-keep-latest/assets/preview-1.webp";
import univerSplitRows2 from "../../../../../agent-native/upstream/mods/univer/univer-split-rows/assets/preview-2.webp";
import univerQuickPivot2 from "../../../../../agent-native/upstream/mods/univer/univer-quick-pivot/assets/preview-2.webp";
import univerHighlightDuplicates1 from "../../../../../agent-native/upstream/mods/univer/univer-highlight-duplicates/assets/preview-1.webp";
import univerHighlightDuplicates2 from "../../../../../agent-native/upstream/mods/univer/univer-highlight-duplicates/assets/preview-2.webp";
import queryGrid from "./mod-promo/dbeaver-query-studio/preview-1.webp";
import queryWorkspace from "./mod-promo/dbeaver-query-studio/preview-2.webp";
import blanksMenu from "../../../../../agent-native/upstream/mods/pdfcraft/pdfcraft-find-blanks/assets/preview-1.webp";
import blanksSelection from "../../../../../agent-native/upstream/mods/pdfcraft/pdfcraft-find-blanks/assets/preview-2.webp";
import duplicateMatches from "../../../../../agent-native/upstream/mods/pdfcraft/pdfcraft-find-duplicates/assets/preview-1.webp";
import duplicatePages from "../../../../../agent-native/upstream/mods/pdfcraft/pdfcraft-find-duplicates/assets/preview-2.webp";
import interleaveDialog from "../../../../../agent-native/upstream/mods/pdfcraft/pdfcraft-interleave-scans/assets/preview-1.webp";
import interleaveMenu from "../../../../../agent-native/upstream/mods/pdfcraft/pdfcraft-interleave-scans/assets/preview-2.webp";
import splitSpreadsDialog from "../../../../../agent-native/upstream/mods/pdfcraft/pdfcraft-split-spreads/assets/preview-1.webp";
import splitSpreadsResult from "../../../../../agent-native/upstream/mods/pdfcraft/pdfcraft-split-spreads/assets/preview-2.webp";
import jspaintMirrorBrush1 from "../../../../../agent-native/upstream/mods/jspaint/jspaint-mirror-brush/assets/preview-1.webp";
import jspaintTilePreview1 from "../../../../../agent-native/upstream/mods/jspaint/jspaint-tile-preview/assets/preview-1.webp";
import jspaintTilePreview2 from "../../../../../agent-native/upstream/mods/jspaint/jspaint-tile-preview/assets/preview-2.webp";
import deckcraftEstimatePacing1 from "../../../../../agent-native/upstream/mods/deckcraft/deckcraft-estimate-pacing/assets/preview-1.webp";
import deckcraftEstimatePacing2 from "../../../../../agent-native/upstream/mods/deckcraft/deckcraft-estimate-pacing/assets/preview-2.webp";
import deckcraftFlagOverflow1 from "../../../../../agent-native/upstream/mods/deckcraft/deckcraft-flag-overflow/assets/preview-1.webp";
import deckcraftFlagOverflow2 from "../../../../../agent-native/upstream/mods/deckcraft/deckcraft-flag-overflow/assets/preview-2.webp";
import wordcraftFindRepeats1 from "../../../../../agent-native/upstream/mods/wordcraft/wordcraft-find-repeats/assets/preview-1.webp";
import wordcraftFindRepeats2 from "../../../../../agent-native/upstream/mods/wordcraft/wordcraft-find-repeats/assets/preview-2.webp";
import wordcraftCheckAcronyms1 from "../../../../../agent-native/upstream/mods/wordcraft/wordcraft-check-acronyms/assets/preview-1.webp";
import wordcraftCheckAcronyms2 from "../../../../../agent-native/upstream/mods/wordcraft/wordcraft-check-acronyms/assets/preview-2.webp";
import designcraftSizeCover1 from "../../../../../agent-native/upstream/mods/designcraft/designcraft-size-cover/assets/preview-1.webp";
import designcraftSizeCover2 from "../../../../../agent-native/upstream/mods/designcraft/designcraft-size-cover/assets/preview-2.webp";
import designcraftWeighCopies1 from "../../../../../agent-native/upstream/mods/designcraft/designcraft-weigh-copies/assets/preview-1.webp";
import designcraftWeighCopies2 from "../../../../../agent-native/upstream/mods/designcraft/designcraft-weigh-copies/assets/preview-2.webp";
import cadcraftTotalPaths1 from "../../../../../agent-native/upstream/mods/cadcraft/cadcraft-total-paths/assets/preview-1.webp";
import cadcraftTotalPaths2 from "../../../../../agent-native/upstream/mods/cadcraft/cadcraft-total-paths/assets/preview-2.webp";
import cadcraftGroupCircles1 from "../../../../../agent-native/upstream/mods/cadcraft/cadcraft-group-circles/assets/preview-1.webp";
import cadcraftGroupCircles2 from "../../../../../agent-native/upstream/mods/cadcraft/cadcraft-group-circles/assets/preview-2.webp";
import filmcraftCopyChapters1 from "../../../../../agent-native/upstream/mods/filmcraft/filmcraft-copy-chapters/assets/preview-1.webp";
import filmcraftCopyChapters2 from "../../../../../agent-native/upstream/mods/filmcraft/filmcraft-copy-chapters/assets/preview-2.webp";
import filmcraftZoomClicks1 from "../../../../../agent-native/upstream/mods/filmcraft/filmcraft-zoom-clicks/assets/preview-1.webp";
import filmcraftZoomClicks2 from "../../../../../agent-native/upstream/mods/filmcraft/filmcraft-zoom-clicks/assets/preview-2.webp";
import soundcraftSelectAlternates1 from "../../../../../agent-native/upstream/mods/soundcraft/soundcraft-select-alternates/assets/preview-1.webp";
import soundcraftSelectAlternates2 from "../../../../../agent-native/upstream/mods/soundcraft/soundcraft-select-alternates/assets/preview-2.webp";
import soundcraftStrumChords1 from "../../../../../agent-native/upstream/mods/soundcraft/soundcraft-strum-chords/assets/preview-1.webp";
import soundcraftStrumChords2 from "../../../../../agent-native/upstream/mods/soundcraft/soundcraft-strum-chords/assets/preview-2.webp";
import materialcraftFindDeadEnds1 from "../../../../../agent-native/upstream/mods/materialcraft/materialcraft-find-dead-ends/assets/preview-1.webp";
import materialcraftFindDeadEnds2 from "../../../../../agent-native/upstream/mods/materialcraft/materialcraft-find-dead-ends/assets/preview-2.webp";
import materialcraftTraceImpact1 from "../../../../../agent-native/upstream/mods/materialcraft/materialcraft-trace-impact/assets/preview-1.webp";
import materialcraftTraceImpact2 from "../../../../../agent-native/upstream/mods/materialcraft/materialcraft-trace-impact/assets/preview-2.webp";
import effectcraftFindGaps1 from "../../../../../agent-native/upstream/mods/effectcraft/effectcraft-find-gaps/assets/preview-1.webp";
import effectcraftFindGaps2 from "../../../../../agent-native/upstream/mods/effectcraft/effectcraft-find-gaps/assets/preview-2.webp";
import effectcraftFindBusyFrames1 from "../../../../../agent-native/upstream/mods/effectcraft/effectcraft-find-busy-frames/assets/preview-1.webp";
import effectcraftFindBusyFrames2 from "../../../../../agent-native/upstream/mods/effectcraft/effectcraft-find-busy-frames/assets/preview-2.webp";
import gridcraftUnpivot1 from "../../../../../agent-native/upstream/mods/gridcraft/gridcraft-unpivot-columns/assets/preview-1.webp";
import gridcraftUnpivot2 from "../../../../../agent-native/upstream/mods/gridcraft/gridcraft-unpivot-columns/assets/preview-2.webp";
import gridcraftCompare1 from "../../../../../agent-native/upstream/mods/gridcraft/gridcraft-compare-sheets/assets/preview-1.webp";
import gridcraftCompare2 from "../../../../../agent-native/upstream/mods/gridcraft/gridcraft-compare-sheets/assets/preview-2.webp";
import notecraftBacklinks1 from "../../../../../agent-native/upstream/mods/notecraft/notecraft-show-backlinks/assets/preview-1.webp";
import notecraftBacklinks2 from "../../../../../agent-native/upstream/mods/notecraft/notecraft-show-backlinks/assets/preview-2.webp";
import notecraftBroken1 from "../../../../../agent-native/upstream/mods/notecraft/notecraft-find-broken-links/assets/preview-1.webp";
import notecraftBroken2 from "../../../../../agent-native/upstream/mods/notecraft/notecraft-find-broken-links/assets/preview-2.webp";
import mailcraftSplit1 from "../../../../../agent-native/upstream/mods/mailcraft/mailcraft-split-inbox/assets/preview-1.webp";
import mailcraftSplit2 from "../../../../../agent-native/upstream/mods/mailcraft/mailcraft-split-inbox/assets/preview-2.webp";
import mailcraftAudience1 from "../../../../../agent-native/upstream/mods/mailcraft/mailcraft-check-audience/assets/preview-1.webp";
import mailcraftAudience2 from "../../../../../agent-native/upstream/mods/mailcraft/mailcraft-check-audience/assets/preview-2.webp";
import vectorCompareGaps1 from "../../../../../agent-native/upstream/mods/vectorcraft/vectorcraft-compare-gaps/assets/preview-1.webp";
import vectorCompareGaps2 from "../../../../../agent-native/upstream/mods/vectorcraft/vectorcraft-compare-gaps/assets/preview-2.webp";
import vectorFractionalEdges1 from "../../../../../agent-native/upstream/mods/vectorcraft/vectorcraft-flag-fractional-edges/assets/preview-1.webp";
import vectorFractionalEdges2 from "../../../../../agent-native/upstream/mods/vectorcraft/vectorcraft-flag-fractional-edges/assets/preview-2.webp";
import lightFocusPeaking1 from "../../../../../agent-native/upstream/mods/lightcraft/lightcraft-focus-peaking/assets/preview-1.webp";
import lightFocusPeaking2 from "../../../../../agent-native/upstream/mods/lightcraft/lightcraft-focus-peaking/assets/preview-2.webp";
import lightBlinkCompare1 from "../../../../../agent-native/upstream/mods/lightcraft/lightcraft-blink-compare/assets/preview-1.webp";
import lightBlinkCompare2 from "../../../../../agent-native/upstream/mods/lightcraft/lightcraft-blink-compare/assets/preview-2.webp";
import lightDarkroom1 from "../../../../../agent-native/upstream/mods/lightcraft/lightcraft-darkroom/assets/preview-1.webp";
import lightDarkroom2 from "../../../../../agent-native/upstream/mods/lightcraft/lightcraft-darkroom/assets/preview-2.webp";
import lightDarkroom3 from "../../../../../agent-native/upstream/mods/lightcraft/lightcraft-darkroom/assets/preview-3.webp";
import solidcraftBedFit1 from "../../../../../agent-native/upstream/mods/solidcraft/solidcraft-check-bed-fit/assets/preview-1.webp";
import solidcraftBedFit2 from "../../../../../agent-native/upstream/mods/solidcraft/solidcraft-check-bed-fit/assets/preview-2.webp";
import solidcraftBlanks1 from "../../../../../agent-native/upstream/mods/solidcraft/solidcraft-compare-blanks/assets/preview-1.webp";
import solidcraftBlanks2 from "../../../../../agent-native/upstream/mods/solidcraft/solidcraft-compare-blanks/assets/preview-2.webp";
import texturecraftSeams1 from "../../../../../agent-native/upstream/mods/texturecraft/texturecraft-check-seams/assets/preview-1.webp";
import texturecraftSeams2 from "../../../../../agent-native/upstream/mods/texturecraft/texturecraft-check-seams/assets/preview-2.webp";
import texturecraftBudget1 from "../../../../../agent-native/upstream/mods/texturecraft/texturecraft-budget-maps/assets/preview-1.webp";
import texturecraftBudget2 from "../../../../../agent-native/upstream/mods/texturecraft/texturecraft-budget-maps/assets/preview-2.webp";
import markmap from "./previews/markmap.png";
import opencut from "./previews/opencut.png";

import missedPlans from "../../../../../agent-native/upstream/mods/super-productivity/super-productivity-freshstart/assets/preview-1.webp";
import movedPlans from "../../../../../agent-native/upstream/mods/super-productivity/super-productivity-freshstart/assets/preview-2.webp";

const captures = import.meta.glob<string>("./gallery/*.webp", {
  eager: true,
  query: "?url",
  import: "default",
});
const galleries = new Map<string, string[]>([
  ["clips", [clipsChapters, clipsLoop]],
  ["openpencil-remap-fonts", [remapDetail, remapPage]],
  ["univer-agent-mentions", [mentionReply, mentionQuestion]],
  ["univer-formula-auditor", [auditorDetail, auditorSheet]],
  ["hyperframes-zoom-clicks", [zoomClicks1, zoomClicks2]],
  ["hyperframes-copy-chapters", [chapters1]],
  ["hyperframes-narration", [narrationDetail, narrationStudio]],
  ["pdfcraft-find-blanks", [blanksSelection, blanksMenu]],
  ["pdfcraft-find-duplicates", [duplicateMatches, duplicatePages]],
  ["pdfcraft-interleave-scans", [interleaveDialog, interleaveMenu]],
  ["pdfcraft-split-spreads", [splitSpreadsDialog, splitSpreadsResult]],
  ["jspaint-mirror-brush", [jspaintMirrorBrush1]],
  ["jspaint-tile-preview", [jspaintTilePreview1, jspaintTilePreview2]],
  ["deckcraft-estimate-pacing", [deckcraftEstimatePacing1, deckcraftEstimatePacing2]],
  ["deckcraft-flag-overflow", [deckcraftFlagOverflow1, deckcraftFlagOverflow2]],
  ["wordcraft-find-repeats", [wordcraftFindRepeats2, wordcraftFindRepeats1]],
  ["wordcraft-check-acronyms", [wordcraftCheckAcronyms2, wordcraftCheckAcronyms1]],
  ["designcraft-size-cover", [designcraftSizeCover1, designcraftSizeCover2]],
  ["designcraft-weigh-copies", [designcraftWeighCopies1, designcraftWeighCopies2]],
  ["cadcraft-total-paths", [cadcraftTotalPaths1, cadcraftTotalPaths2]],
  ["cadcraft-group-circles", [cadcraftGroupCircles1, cadcraftGroupCircles2]],
  ["filmcraft-copy-chapters", [filmcraftCopyChapters1, filmcraftCopyChapters2]],
  ["filmcraft-zoom-clicks", [filmcraftZoomClicks1, filmcraftZoomClicks2]],
  ["soundcraft-select-alternates", [soundcraftSelectAlternates2, soundcraftSelectAlternates1]],
  ["soundcraft-strum-chords", [soundcraftStrumChords1, soundcraftStrumChords2]],
  ["materialcraft-find-dead-ends", [materialcraftFindDeadEnds1, materialcraftFindDeadEnds2]],
  ["materialcraft-trace-impact", [materialcraftTraceImpact1, materialcraftTraceImpact2]],
  ["effectcraft-find-gaps", [effectcraftFindGaps1, effectcraftFindGaps2]],
  ["effectcraft-find-busy-frames", [effectcraftFindBusyFrames1, effectcraftFindBusyFrames2]],
  ["gridcraft-unpivot-columns", [gridcraftUnpivot1, gridcraftUnpivot2]],
  ["gridcraft-compare-sheets", [gridcraftCompare1, gridcraftCompare2]],
  ["notecraft-show-backlinks", [notecraftBacklinks1, notecraftBacklinks2]],
  ["notecraft-find-broken-links", [notecraftBroken1, notecraftBroken2]],
  ["mailcraft-split-inbox", [mailcraftSplit1, mailcraftSplit2]],
  ["mailcraft-check-audience", [mailcraftAudience1, mailcraftAudience2]],
  ["vectorcraft-compare-gaps", [vectorCompareGaps1, vectorCompareGaps2]],
  ["vectorcraft-flag-fractional-edges", [vectorFractionalEdges1, vectorFractionalEdges2]],
  ["lightcraft-focus-peaking", [lightFocusPeaking1, lightFocusPeaking2]],
  ["lightcraft-blink-compare", [lightBlinkCompare1, lightBlinkCompare2]],
  ["lightcraft-darkroom", [lightDarkroom1, lightDarkroom2, lightDarkroom3]],
  ["solidcraft-check-bed-fit", [solidcraftBedFit1, solidcraftBedFit2]],
  ["solidcraft-compare-blanks", [solidcraftBlanks1, solidcraftBlanks2]],
  ["texturecraft-check-seams", [texturecraftSeams1, texturecraftSeams2]],
  ["texturecraft-budget-maps", [texturecraftBudget1, texturecraftBudget2]],
  ["univer-unpivot-columns", [unpivotDetail, unpivotSheet]],
  ["univer-match-names", [matchNamesDetail, matchNamesSheet]],
  ["univer-compare-sheets", [univerCompareSheets1, univerCompareSheets2]],
  ["univer-split-rows", [univerSplitRows1, univerSplitRows2]],
  ["univer-quick-pivot", [univerQuickPivot1, univerQuickPivot2]],
  ["univer-keep-latest", [univerKeepLatest1]],
  ["univer-highlight-duplicates", [univerHighlightDuplicates1, univerHighlightDuplicates2]],
  ["super-productivity-freshstart", [missedPlans, movedPlans]],
  ["dbeaver-query-studio", [queryGrid, queryWorkspace]],
  ["markmap", [markmap]],
  ["opencut", [opencut]],
]);
for (const path of Object.keys(captures).sort()) {
  const id = path.slice(path.lastIndexOf("/") + 1, path.lastIndexOf("-"));
  galleries.set(id, [...(galleries.get(id) ?? []), captures[path]!]);
}

export function galleryImages(id: string) {
  return galleries.get(id);
}

export function StoreGallery({ id, name }: { readonly id: string; readonly name: string }) {
  const images = galleries.get(id);
  const gt = useGT();
  const description = descriptionFor(id);
  return (
    <>
      {images ? <ScreenshotGallery key={id} name={name} images={images} variant="app" /> : null}
      {description ? (
        <section className={images ? "space-y-2 pt-2" : "space-y-2"}>
          <h2 className="text-lg font-semibold tracking-tight">
            <StoreTitle>{gt`About ${{ name }}`}</StoreTitle>
          </h2>
          <p className="max-w-prose wrap-anywhere text-base leading-relaxed text-foreground/85">
            {description}
          </p>
          <StoreHighlights id={id} />
        </section>
      ) : null}
    </>
  );
}

export function ScreenshotGallery({
  name,
  images,
  video,
  heading,
  badge,
  stacked = false,
  variant = "mod",
}: {
  readonly name: string;
  readonly images: readonly string[];
  readonly video?: StoreClip | undefined;
  readonly badge?: ReactNode;
  readonly stacked?: boolean | undefined;
  readonly heading?: string | undefined;
  readonly variant?: "app" | "mod";
}) {
  const gt = useGT();
  const [index, setIndex] = useState(0);
  const [expanded, setExpanded] = useState(false);
  if (!images.length) return null;
  const mod = variant === "mod";
  const collapsed = stacked && !expanded && images.length > 2;
  const multiple = images.length > 1;
  const active = index < images.length ? index : 0;
  const move = (delta: number) => setIndex((active + delta + images.length) % images.length);
  const label = (i: number) => {
    if (!mod && images[i] === clipsChapters) return name + " · " + gt`Copy chapters`;
    if (!mod && images[i] === clipsLoop) return name + " · " + gt`Loop selection`;
    return mod && !multiple
      ? name
      : gt`${{ name }} screenshot ${{ number: i + 1 }} of ${{ count: images.length }}`;
  };
  function keys(event: React.KeyboardEvent) {
    if (!multiple || event.altKey || event.metaKey || event.ctrlKey) return;
    if (event.key === "ArrowRight" || event.key === "ArrowLeft") {
      event.preventDefault();
      event.stopPropagation();
      move(event.key === "ArrowRight" ? 1 : -1);
    }
  }
  const controls = multiple ? (
    <div className="flex items-center justify-center gap-3">
      <Button
        size="icon-sm"
        variant="ghost"
        aria-label={gt`Previous screenshot`}
        onClick={() => move(-1)}
      >
        <ChevronLeftIcon />
      </Button>
      <span className="text-xs tabular-nums" aria-live="polite">
        {active + 1} / {images.length}
      </span>
      <Button
        size="icon-sm"
        variant="ghost"
        aria-label={gt`Next screenshot`}
        onClick={() => move(1)}
      >
        <ChevronRightIcon />
      </Button>
    </div>
  ) : null;
  return (
    <div
      className="@container min-w-0 max-w-full space-y-2"
      role="group"
      aria-label={gt`Screenshots`}
    >
      {(!mod || heading) && (
        <h2 className="flex flex-wrap items-baseline gap-x-2 gap-y-1 text-lg font-semibold tracking-tight text-balance">
          <StoreTitle>{heading ?? gt`Screenshots`}</StoreTitle>
          {!mod && (
            <span className="text-sm font-normal whitespace-nowrap text-muted-foreground tabular-nums">
              {heading && gt`Screenshots`} ({images.length})
            </span>
          )}
        </h2>
      )}
      <Dialog>
        <div
          className={cn(
            stacked ? "flex flex-col" : "flex snap-x overflow-x-auto [scrollbar-width:thin]",
            badge ? "gap-6 scroll-pl-5 pb-5 pl-5" : "gap-3 pb-2",
          )}
        >
          {video && images[0] && (
            <div
              className={cn(
                "shrink-0 snap-start rounded-xl",
                !stacked && "h-[min(55cqw,42vh,23rem)]",
              )}
              style={{ aspectRatio: video.width / video.height }}
            >
              <StoreVideo clip={video} poster={images[0]} alt={name} />
            </div>
          )}
          {(collapsed ? images.slice(0, 2) : images).map((src, i) => (
            <DialogTrigger
              key={label(i)}
              onClick={() => setIndex(i)}
              render={
                <button
                  type="button"
                  className={cn(
                    "group relative shrink-0 cursor-zoom-in rounded-xl focus-visible:inset-ring-2 focus-visible:inset-ring-ring",
                    !stacked && "h-[min(55cqw,42vh,23rem)] snap-start",
                  )}
                />
              }
              aria-label={gt`Enlarge ${{ name: label(i) }}`}
              onKeyDown={(event) => {
                if (event.altKey || event.metaKey || event.ctrlKey) return;
                const next =
                  event.key === "ArrowRight"
                    ? event.currentTarget.nextElementSibling
                    : event.key === "ArrowLeft"
                      ? event.currentTarget.previousElementSibling
                      : null;
                if (next instanceof HTMLElement && next.offsetWidth) {
                  event.preventDefault();
                  next.focus();
                  next.scrollIntoView({ block: "nearest", inline: "nearest" });
                }
              }}
            >
              <img
                src={src}
                alt={label(i)}
                className={cn(
                  "block rounded-[inherit] object-contain",
                  stacked ? "h-auto w-full" : "h-full w-auto max-w-none",
                )}
              />
              {i === 0 && badge}
              <span className="absolute right-3 bottom-3 rounded-full bg-black/70 p-2 text-white opacity-0 transition-opacity group-hover:opacity-100 group-focus-visible:opacity-100">
                <Maximize2Icon className="size-4" />
              </span>
            </DialogTrigger>
          ))}
        </div>
        {collapsed && (
          <Button variant="outline" size="sm" onClick={() => setExpanded(true)}>
            {gt`Show more`}
          </Button>
        )}
        <DialogPopup className="w-fit max-w-[95vw]" onKeyDown={keys}>
          <div className="space-y-3 p-4">
            <div className="pr-8">
              <DialogTitle>
                <StoreTitle>{name}</StoreTitle>
              </DialogTitle>
            </div>
            <img
              src={images[active]}
              alt={label(active)}
              className="mx-auto max-h-[min(78vh,calc(100dvh-10rem))] max-w-[min(90vw,calc(100vw-3rem))] rounded-md object-contain"
            />
            {controls}
          </div>
        </DialogPopup>
      </Dialog>
    </div>
  );
}

// Only the lead promo crops its screenshot. The strip and dialog show the original.
type Focus = readonly [zoom: number, x: number, y: number];
const focus = new Map<string, Focus>([
  ["figcraft-classic", [1.6, 50, 96]],
  ["figcraft-swatch-pinning", [1.5, 92, 96]],
  ["figcraft-export-presets", [1.85, 100, 92]],
  ["figcraft-merge-shades", [1.55, 82, 62]],
  ["photocraft-history", [1.55, 36, 27]],
  ["excalidraw-code", [1.8, 50, 47]],
  ["excalidraw-dark", [1.12, 50, 38]],
  ["excalidraw-agent-mentions", [2.35, 77, 84]],
  ["figcraft:agent-mentions", [2, 60, 49]],
  ["photocraft:agent-mentions", [1.85, 100, 88]],
  ["squoosh-presets", [1.65, 100, 74]],
  ["pdfcraft-ocr", [1.95, 100, 0]],
  ["super-productivity-focus3", [1.32, 65, 5]],
  ["mail-priority-inbox", [1.75, 0, 0]],
  ["mail-split-pane", [1.14, 0, 0]],
  ["mail-compose-dock", [2, 100, 100]],
  ["calendar-focus-blocks", [1.26, 50, 100]],
  ["mail-unanswered-questions", [1.85, 54, 96]],
  ["calendar-conflict-preview", [1.6, 100, 40]],
  ["content-promise-checklist", [1.6, 50, 15]],
  ["merge-review-draft-tray", [1.8, 100, 0]],
  ["posthog-rotate-dashboards", [1, 50, 50]],
  ["opencode-review", [1, 100, 0]],
  ["opencode-diff-bookmarks", [1, 50, 50]],
  ["mailspring:keyboard-palette", [1, 50, 50]],
  ["mailspring-palette", [1, 50, 50]],
  ["mailspring-smart-followups", [1, 50, 50]],
  ["mailspring:mailspring-smart-followups", [1, 50, 50]],
  ["mailspring-split-inbox", [1, 50, 50]],
  ["mailspring-check-recipients", [1, 50, 50]],
  ["mailspring:split-inbox", [1, 50, 50]],
  ["mailspring:check-recipients", [1, 50, 50]],
  ["figcraft:original-tabs", [2, 0, 0]],
  ["inbox", [2.4, 50, 50]],
  ["sidebar", [3, 0, 0]],
  ["rows", [2.8, 0, 5]],
]);

export function StoreScreenshot({
  src,
  video,
  modId,
  badge,
  alt,
}: {
  src: string;
  video?: StoreClip | undefined;
  modId?: string | undefined;
  badge?: ReactNode;
  alt: string;
}) {
  const [zoom, x, y] = focus.get(modId ?? "") ?? [1, 50, 0];
  const point = x + "% " + y + "%";
  return (
    <span
      className={cn(styles.featureFrame, video && "pointer-events-none z-20")}
      data-mod={modId}
      style={video ? { aspectRatio: video.width / video.height } : undefined}
    >
      <span className={styles.capture}>
        {video ? (
          <StoreVideo clip={video} poster={src} alt={alt} tile />
        ) : (
          <img
            src={src}
            alt={alt}
            className={cn(
              "size-full",
              modId &&
                modId !== "super-productivity-freshstart" &&
                modId !== "local-assistant-mentions" &&
                modId !== "browser-element-picker"
                ? "object-cover"
                : "object-contain",
            )}
            style={{
              objectPosition: point,
              transformOrigin: point,
              transform: "scale(" + zoom + ")",
            }}
          />
        )}
      </span>
      {badge}
    </span>
  );
}
