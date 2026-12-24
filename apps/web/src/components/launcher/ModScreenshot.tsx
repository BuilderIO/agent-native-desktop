import { modImages, modVideo } from "./ModArtwork";
import { ScreenshotGallery, galleryImages } from "./StoreGallery";
import compactRows from "./previews/compact-after.jpg";

const captures = [
  "univer-agent-mentions",
  "univer-compare-sheets",
  "univer-split-rows",
  "univer-quick-pivot",
  "univer-keep-latest",
  "univer-highlight-duplicates",
  "univer-formula-auditor",
  "univer-unpivot-columns",
  "univer-match-names",
  "openpencil-remap-fonts",
  "browser-element-picker",
  "rows",
  "simple-sidebar",
  "inbox",
  "sidebar",
  "figcraft-classic",
  "photocraft-history",
  "photocraft-darkroom",
  "hyperframes-zoom-clicks",
  "hyperframes-copy-chapters",
  "hyperframes-narration",
  "posthog-pin-baseline",
  "excalidraw-code",
  "pdfcraft-agent-mentions",
  "pdfcraft-ocr",
  "pdfcraft-find-blanks",
  "pdfcraft-find-duplicates",
  "pdfcraft-interleave-scans",
  "pdfcraft-split-spreads",
  "jspaint-mirror-brush",
  "jspaint-tile-preview",
  "deckcraft-estimate-pacing",
  "deckcraft-flag-overflow",
  "wordcraft-find-repeats",
  "wordcraft-check-acronyms",
  "designcraft-size-cover",
  "designcraft-weigh-copies",
  "cadcraft-total-paths",
  "cadcraft-group-circles",
  "filmcraft-copy-chapters",
  "filmcraft-zoom-clicks",
  "soundcraft-select-alternates",
  "soundcraft-strum-chords",
  "materialcraft-find-dead-ends",
  "materialcraft-trace-impact",
  "effectcraft-find-gaps",
  "effectcraft-find-busy-frames",
  "gridcraft-unpivot-columns",
  "gridcraft-compare-sheets",
  "notecraft-show-backlinks",
  "notecraft-find-broken-links",
  "mailcraft-split-inbox",
  "mailcraft-check-audience",
  "vectorcraft-compare-gaps",
  "vectorcraft-flag-fractional-edges",
  "lightcraft-focus-peaking",
  "lightcraft-blink-compare",
  "lightcraft-darkroom",
  "solidcraft-check-bed-fit",
  "solidcraft-compare-blanks",
  "texturecraft-check-seams",
  "texturecraft-budget-maps",
  "squoosh-batch",
  "squoosh-presets",
  "super-productivity-focus3",
  "super-productivity-freshstart",
  "super-productivity-quick-capture",
] as const;
export type ModCapture = (typeof captures)[number];

const supported = new Set<string>([
  ...captures,
  "local-assistant-mentions",
  "mail-compose-dock",
  "mail-priority-inbox",
  "mail-unanswered-questions",
  "calendar-conflict-preview",
  "merge-review-draft-tray",
]);

// Most archived sets start with a stock QA control. Only show the mod in use.
export function modScreenshots(id: string): readonly string[] {
  if (
    id === "clips-copy-chapters" ||
    id === "clips-loop-selection" ||
    id === "design-stress-text" ||
    id === "design-check-tap-zones" ||
    id === "pdfcraft-agent-mentions" ||
    id === "pdfcraft-ocr" ||
    id === "posthog-pin-baseline" ||
    id === "squoosh-presets" ||
    id === "super-productivity-quick-capture" ||
    id === "super-productivity-focus3"
  )
    return modImages(id);
  if (id === "rows") return [compactRows];
  if (id === "sidebar" || id === "inbox") {
    const frames = galleryImages("needs-you") ?? [];
    return id === "sidebar" ? frames.slice(1, 2) : frames;
  }
  if (!supported.has(id)) return [];
  const images = galleryImages(id) ?? [];
  if (
    id === "super-productivity-freshstart" ||
    id === "univer-agent-mentions" ||
    id === "univer-compare-sheets" ||
    id === "univer-split-rows" ||
    id === "univer-quick-pivot" ||
    id === "univer-keep-latest" ||
    id === "univer-highlight-duplicates" ||
    id === "univer-formula-auditor" ||
    id === "hyperframes-zoom-clicks" ||
    id === "hyperframes-copy-chapters" ||
    id === "hyperframes-narration" ||
    id === "univer-unpivot-columns" ||
    id === "univer-match-names" ||
    id === "openpencil-remap-fonts" ||
    id === "browser-element-picker" ||
    id === "pdfcraft-find-blanks" ||
    id === "pdfcraft-find-duplicates" ||
    id === "pdfcraft-interleave-scans" ||
    id === "pdfcraft-split-spreads" ||
    id === "jspaint-mirror-brush" ||
    id === "jspaint-tile-preview" ||
    id === "deckcraft-estimate-pacing" ||
    id === "deckcraft-flag-overflow" ||
    id === "wordcraft-find-repeats" ||
    id === "wordcraft-check-acronyms" ||
    id === "designcraft-size-cover" ||
    id === "designcraft-weigh-copies" ||
    id === "cadcraft-total-paths" ||
    id === "cadcraft-group-circles" ||
    id === "filmcraft-copy-chapters" ||
    id === "filmcraft-zoom-clicks" ||
    id === "soundcraft-select-alternates" ||
    id === "soundcraft-strum-chords" ||
    id === "materialcraft-find-dead-ends" ||
    id === "materialcraft-trace-impact" ||
    id === "effectcraft-find-gaps" ||
    id === "effectcraft-find-busy-frames" ||
    id === "gridcraft-unpivot-columns" ||
    id === "gridcraft-compare-sheets" ||
    id === "notecraft-show-backlinks" ||
    id === "notecraft-find-broken-links" ||
    id === "mailcraft-split-inbox" ||
    id === "mailcraft-check-audience" ||
    id === "vectorcraft-compare-gaps" ||
    id === "vectorcraft-flag-fractional-edges" ||
    id === "lightcraft-focus-peaking" ||
    id === "lightcraft-blink-compare" ||
    id === "lightcraft-darkroom" ||
    id === "solidcraft-check-bed-fit" ||
    id === "solidcraft-compare-blanks" ||
    id === "texturecraft-check-seams" ||
    id === "texturecraft-budget-maps" ||
    id === "photocraft-darkroom"
  )
    return images;
  return images.slice(-1);
}

export function ModScreenshot({ id, name }: { id: string; name: string }) {
  return (
    <ScreenshotGallery
      video={modVideo(id)}
      key={id}
      name={name}
      images={modScreenshots(id)}
      variant="mod"
    />
  );
}
