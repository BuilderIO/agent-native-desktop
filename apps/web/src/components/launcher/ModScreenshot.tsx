import { ScreenshotGallery, galleryImages } from "./StoreGallery";
import browser from "./previews/picker-browser.webp";
import composer from "./previews/picker-composer.webp";
import compactRows from "./previews/compact-after.jpg";
import { cn } from "~/lib/utils";

// Keep the full, unmodified window available behind each close-up. Coordinates
// are in capture pixels so a narrower card never clips the control it explains.
const captures = {
  "browser-element-picker": [1360, 840, "312 375 380 90"],
  rows: [2200, 1708, "0 108 510 408"],
  "simple-sidebar": [1024, 768, "0 96 256 266"],
  inbox: [2920, 1708, "948 535 1024 638"],
  sidebar: [2920, 1708, "0 92 512 320"],
  "figcraft-comments": [2920, 1800, "1320 702 816 442"],
  "photocraft-comments": [2920, 1800, "744 337 760 380"],
  "figcraft-classic": [1280, 800, "124 36 860 196"],
  "photocraft-history": [1440, 900, "320 94 540 483"],
  "hyperframes-narration": [1440, 900, "1024 198 406 185"],
  "excalidraw-code": [2720, 1588, "670 521 1380 519"],
  "pdfcraft-ocr": [1440, 900, "1010 74 378 300"],
  "squoosh-batch": [2560, 1736, "129 18 1730 812"],
  "super-productivity-focus3": [2880, 1800, "760 200 1860 860"],
  "super-productivity-alltasks": [2880, 1800, "820 120 1740 850"],
  "super-productivity-freshstart": [2880, 1800, "760 275 1860 865"],
} as const;
export type ModCapture = keyof typeof captures;

const workspaceScreens = new Set([
  "mail-compose-dock",
  "mail-priority-inbox",
  "mail-unanswered-questions",
  "calendar-conflict-preview",
  "merge-review-draft-tray",
]);

// Most archived sets start with a stock QA control. Only show the mod in use.
export function modScreenshots(id: string): readonly string[] {
  if (id === "rows") return [compactRows];
  if (id === "sidebar" || id === "inbox") {
    const frames = galleryImages("needs-you") ?? [];
    return id === "sidebar" ? frames.slice(1, 2) : frames;
  }
  if (!Object.hasOwn(captures, id) && !workspaceScreens.has(id)) return [];
  const images = galleryImages(id) ?? [];
  if (id === "browser-element-picker") return images;
  return images.slice(-1);
}

export function ModCover({ id, compact = false }: { id: ModCapture; compact?: boolean }) {
  const [width, height, viewBox] = captures[id];
  const src = id === "browser-element-picker" ? modScreenshots(id).at(-1) : modScreenshots(id)[0];
  if (!src) return null;
  return (
    <span
      className={cn(
        "relative flex w-full items-center justify-center overflow-hidden rounded-xl group-focus-visible:ring-2 group-focus-visible:ring-inset group-focus-visible:ring-ring",
        compact ? "h-32" : "h-44",
      )}
    >
      <svg
        viewBox={viewBox}
        aria-hidden="true"
        className="max-h-full max-w-full overflow-hidden rounded-lg border"
      >
        <image href={src} width={width} height={height} />
      </svg>
    </span>
  );
}

export function ModScreenshot({ id, name }: { id: string; name: string }) {
  return (
    <ScreenshotGallery
      key={id}
      name={name}
      images={modScreenshots(id)}
      variant="mod"
      {...(id === "browser-element-picker" ? { previews: [browser, composer] } : {})}
    />
  );
}
