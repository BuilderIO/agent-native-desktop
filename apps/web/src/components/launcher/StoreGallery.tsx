import { appPromo, appSlides, type AppSlide } from "./storeAppPromos";
import { StoreVideo, type StoreClip } from "./StoreVideo";
import { StoreTitle } from "./StoreTitle";
import { StoreHighlights } from "./StoreHighlights";
import { useGT } from "gt-react";
import { ChevronLeftIcon, ChevronRightIcon, Maximize2Icon, PlayIcon } from "lucide-react";
import { useState, type ReactNode } from "react";
import { cn } from "~/lib/utils";
import { Popover, PopoverPopup, PopoverTrigger } from "../ui/popover";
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
import vectorFractionalEdges1 from "../../../../../agent-native/upstream/mods/vectorcraft/vectorcraft-flag-fractional-edges/assets/preview-1.webp";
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
  ["vectorcraft-compare-gaps", [vectorCompareGaps1]],
  ["vectorcraft-flag-fractional-edges", [vectorFractionalEdges1]],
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
      <AppGallery key={id} id={id} name={name} images={images ?? []} />
      {description ? (
        <section className="space-y-2 pt-5">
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

export function GalleryPopup({
  name,
  images,
  active = 0,
  setIndex,
  label,
  video,
}: {
  name: string;
  images: readonly string[];
  active?: number;
  setIndex?: (i: number) => void;
  label?: (i: number) => string;
  video?: StoreClip | undefined;
}) {
  const gt = useGT();
  const multiple = images.length > 1 && !!setIndex;
  const move = (delta: number) => setIndex?.((active + delta + images.length) % images.length);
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
    <DialogPopup className="w-fit max-w-[95vw]" onKeyDown={keys}>
      <div className="space-y-3 p-4">
        <div className="pr-8">
          <DialogTitle>
            <StoreTitle>{name}</StoreTitle>
          </DialogTitle>
        </div>
        {video ? (
          <div
            className="mx-auto rounded-md"
            style={{
              width: `min(90vw, calc(100vw - 3rem), calc((100dvh - 10rem) * ${video.width / video.height}))`,
            }}
          >
            <StoreVideo clip={video} poster={images[active]!} alt={name} />
          </div>
        ) : (
          <img
            src={images[active]}
            alt={label?.(active) ?? name}
            className="mx-auto max-h-[min(78vh,calc(100dvh-10rem))] max-w-[min(90vw,calc(100vw-3rem))] rounded-md object-contain"
          />
        )}
        {controls}
      </div>
    </DialogPopup>
  );
}

export function ScreenshotGallery({
  name,
  images,
  video,
  heading,
  badge,
  stacked = false,
}: {
  readonly name: string;
  readonly images: readonly string[];
  readonly video?: (StoreClip & { poster?: string; alt?: string }) | undefined;
  readonly badge?: ReactNode;
  readonly stacked?: boolean | undefined;
  readonly heading?: string | undefined;
}) {
  const gt = useGT();
  const [index, setIndex] = useState(0);
  const [expanded, setExpanded] = useState(false);
  if (!images.length) return null;
  const collapsed = stacked && !expanded && images.length > 2;
  const multiple = images.length > 1;
  const active = index < images.length ? index : 0;
  const label = (i: number) =>
    !multiple
      ? name
      : gt`${{ name }} screenshot ${{ number: i + 1 }} of ${{ count: images.length }}`;
  return (
    <div
      className="@container min-w-0 max-w-full space-y-2"
      role="group"
      aria-label={gt`Screenshots`}
    >
      {heading && (
        <h2 className="flex flex-wrap items-baseline gap-x-2 gap-y-1 text-lg font-semibold tracking-tight text-balance">
          <StoreTitle>{heading}</StoreTitle>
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
                "max-w-full shrink-0 snap-start rounded-xl",
                !stacked && "h-[min(55cqw,42vh,23rem)]",
              )}
              style={{ aspectRatio: video.width / video.height }}
            >
              <StoreVideo clip={video} poster={video.poster ?? images[0]} alt={video.alt ?? name} />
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
        <GalleryPopup
          name={name}
          images={images}
          active={active}
          setIndex={setIndex}
          label={label}
        />
      </Dialog>
    </div>
  );
}

export function AppGallery({
  id,
  name,
  images,
}: {
  id?: string;
  name: string;
  images: readonly string[];
}) {
  const gt = useGT();
  const [selected, select] = useState<string>();
  const [creditsOpen, setCreditsOpen] = useState(false);
  const [failed, setFailed] = useState<string[]>([]);
  const promo = id && appPromo(id);
  const local: AppSlide[] = images.map((src, i) => ({
    src,
    alt:
      src === clipsChapters
        ? name + " · " + gt`Copy chapters`
        : src === clipsLoop
          ? name + " · " + gt`Loop selection`
          : gt`${{ name }} screenshot ${{ number: i + 1 }} of ${{ count: images.length }}`,
  }));
  if (promo)
    local.unshift({ src: promo.poster, alt: promo.alt, clip: promo, credits: promo.credits });
  const shared = id && navigator.onLine ? appSlides(id) : undefined;
  const available = shared?.filter((item) => !failed.includes(item.src));
  const slides = available?.length ? available : local;
  const slide = slides.find((item) => item.src === selected) ?? slides[0];
  if (!slide) return null;
  const pictures = slides.filter((item) => !item.clip);
  const multiple = slides.length > 1;
  function unavailable(src: string) {
    if (slides !== local)
      setFailed((previous) => (previous.includes(src) ? previous : [...previous, src]));
  }
  return (
    <div
      className="@container min-w-0 max-w-full space-y-3"
      role="group"
      aria-label={gt`Screenshots`}
    >
      <Dialog>
        <div
          className={cn(
            "grid min-w-0 items-start gap-3",
            multiple && "@min-[640px]:grid-cols-[minmax(0,1fr)_min(20%,11rem)] @min-[640px]:gap-4",
          )}
        >
          <div className="mx-auto grid w-full max-w-[960px] min-w-0 place-items-center rounded-xl">
            {slide.clip ? (
              <div className="w-full rounded-[inherit]" style={{ maxWidth: slide.clip.width }}>
                <StoreVideo
                  key={slide.clip.src}
                  clip={slide.clip}
                  poster={slide.src}
                  alt={slide.alt}
                />
              </div>
            ) : (
              <DialogTrigger
                render={
                  <button
                    type="button"
                    className="group relative w-full cursor-zoom-in rounded-[inherit] focus-visible:inset-ring-2 focus-visible:inset-ring-ring"
                  />
                }
                aria-label={gt`Enlarge ${{ name: slide.alt }}`}
              >
                <img
                  src={slide.src}
                  alt={slide.alt}
                  width={slide.width}
                  height={slide.height}
                  onError={() => unavailable(slide.src)}
                  className="mx-auto block max-h-[70vh] w-full rounded-[inherit] object-contain"
                />
                <span className="absolute right-3 bottom-3 rounded-full bg-black/70 p-2 text-white opacity-0 transition-opacity group-hover:opacity-100 group-focus-visible:opacity-100">
                  <Maximize2Icon className="size-4" />
                </span>
              </DialogTrigger>
            )}
          </div>
          {multiple && (
            <div className="flex flex-wrap gap-2.5 @min-[640px]:flex-col @min-[640px]:flex-nowrap @min-[640px]:gap-2">
              {slides.map((item, i) => (
                <button
                  key={item.src}
                  type="button"
                  aria-label={item.alt}
                  aria-pressed={item === slide}
                  className="relative w-[calc((100%-1.25rem)/3)] max-w-28 cursor-pointer rounded-md p-1 hover:inset-ring hover:inset-ring-muted-foreground focus-visible:outline-2 focus-visible:-outline-offset-4 focus-visible:outline-ring aria-pressed:inset-ring-2 aria-pressed:inset-ring-foreground @min-[640px]:w-full @min-[640px]:max-w-none"
                  onClick={() => select(item.src)}
                  onKeyDown={(event) => {
                    if (event.altKey || event.metaKey || event.ctrlKey) return;
                    const delta =
                      event.key === "ArrowRight" || event.key === "ArrowDown"
                        ? 1
                        : event.key === "ArrowLeft" || event.key === "ArrowUp"
                          ? -1
                          : 0;
                    if (!delta) return;
                    event.preventDefault();
                    event.stopPropagation();
                    const next = (i + delta + slides.length) % slides.length;
                    select(slides[next]!.src);
                    const target = event.currentTarget.parentElement?.children[next];
                    if (target instanceof HTMLElement) target.focus();
                  }}
                >
                  <img
                    src={item.src}
                    alt=""
                    onError={() => unavailable(item.src)}
                    className="aspect-[8/5] w-full rounded-[inherit] object-contain"
                  />
                  {item.clip && (
                    <span className="absolute inset-0 grid place-items-center">
                      <PlayIcon className="size-7 rounded-full bg-black/70 fill-current p-1.5 text-white" />
                    </span>
                  )}
                </button>
              ))}
            </div>
          )}
        </div>
        {!slide.clip && (
          <GalleryPopup
            name={name}
            images={pictures.map((item) => item.src)}
            active={pictures.indexOf(slide)}
            setIndex={(i) => select(pictures[i]!.src)}
            label={(i) => pictures[i]!.alt}
          />
        )}
      </Dialog>
      {slide.credits && slide.credits.length > 0 && (
        <Popover key={slide.src} open={creditsOpen} onOpenChange={setCreditsOpen}>
          <PopoverTrigger
            openOnHover
            onFocus={(event) => {
              if (event.currentTarget.matches(":focus-visible")) setCreditsOpen(true);
            }}
            render={<Button variant="ghost-subtle" size="xs" />}
          >
            {gt`Image credits`}
          </PopoverTrigger>
          <PopoverPopup
            width="md"
            padding="compact"
            align="start"
            side="top"
            initialFocus={false}
            aria-label={gt`Image credits`}
          >
            <ul className="space-y-2 text-xs leading-relaxed wrap-anywhere">
              {slide.credits.map(({ text, href, license }) => (
                <li key={text}>
                  {href ? (
                    <a
                      className="underline underline-offset-2"
                      href={new URL(href, "https://www.agent-native.com").href}
                      target="_blank"
                      rel="noreferrer"
                    >
                      {text}
                    </a>
                  ) : (
                    text
                  )}
                  {license && (
                    <a
                      className="ms-1 underline"
                      href={license.href}
                      target="_blank"
                      rel="noreferrer"
                    >
                      {license.name}
                    </a>
                  )}
                </li>
              ))}
            </ul>
          </PopoverPopup>
        </Popover>
      )}
      {slide.notes?.map((note) => (
        <p key={note} className="text-xs text-muted-foreground">
          {note}
        </p>
      ))}
    </div>
  );
}
