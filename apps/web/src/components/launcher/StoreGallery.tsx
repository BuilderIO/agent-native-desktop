import styles from "./launcher-art.module.css";
import { StoreHighlights } from "./StoreHighlights";
import { useGT } from "gt-react";
import { ChevronLeftIcon, ChevronRightIcon, Maximize2Icon } from "lucide-react";
import { useState } from "react";
import { cn } from "~/lib/utils";
import { Button } from "../ui/button";
import { Dialog, DialogPopup, DialogTitle, DialogTrigger } from "../ui/dialog";
import { descriptionFor } from "./storeDescriptions";
import markmap from "./previews/markmap.png";
import opencut from "./previews/opencut.png";

const captures = import.meta.glob<string>("./gallery/*.webp", {
  eager: true,
  query: "?url",
  import: "default",
});
const galleries = new Map<string, string[]>([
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
          <h2 className="text-lg font-semibold tracking-tight">{gt("About {name}", { name })}</h2>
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
  heading,
  variant = "mod",
  modId,
}: {
  readonly name: string;
  readonly images: readonly string[];
  readonly heading?: string | undefined;
  readonly variant?: "app" | "mod";
  readonly modId?: string | undefined;
}) {
  const gt = useGT();
  const [index, setIndex] = useState(0);
  const [expanded, setExpanded] = useState(false);
  if (!images.length) return null;
  const mod = variant === "mod";
  const multiple = images.length > 1;
  const active = index < images.length ? index : 0;
  const move = (delta: number) => setIndex((active + delta + images.length) % images.length);
  const label = (i: number) =>
    mod && !multiple
      ? name
      : gt("{name} screenshot {number} of {count}", { name, number: i + 1, count: images.length });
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
        aria-label={gt("Previous screenshot")}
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
        aria-label={gt("Next screenshot")}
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
      aria-label={gt("Screenshots")}
    >
      <h2 className="text-lg font-semibold tracking-tight text-balance wrap-anywhere">
        {heading ?? gt("Screenshots")}
      </h2>
      <Dialog>
        <div className="flex flex-col items-start gap-4 px-1 pt-1 pb-2 @md:flex-row @md:snap-x @md:snap-mandatory @md:overflow-x-auto [scrollbar-width:thin]">
          {images.map((src, i) => (
            <DialogTrigger
              key={label(i)}
              onClick={() => setIndex(i)}
              render={
                <button
                  type="button"
                  className={cn(
                    "group relative aspect-[16/10] w-full min-w-0 shrink-0 cursor-zoom-in snap-start overflow-hidden rounded-xl focus-visible:inset-ring-2 focus-visible:inset-ring-ring @md:w-[92%] @md:max-w-[min(76vh,42rem)] @md:only:w-full @2xl:w-[46%]",
                    i >= 2 && !expanded && "@max-md:hidden",
                  )}
                />
              }
              aria-label={gt("Enlarge {name}", { name: label(i) })}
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
              <StoreScreenshot src={src} modId={modId} index={i} alt={label(i)} gallery />
              <span className="absolute right-3 bottom-3 rounded-full bg-black/70 p-2 text-white opacity-0 transition-opacity group-hover:opacity-100 group-focus-visible:opacity-100">
                <Maximize2Icon className="size-4" />
              </span>
            </DialogTrigger>
          ))}
        </div>
        {images.length > 2 && (
          <Button
            variant="ghost"
            size="sm"
            className="w-full @md:hidden"
            aria-expanded={expanded}
            onClick={() => setExpanded(!expanded)}
          >
            {expanded ? gt("Show less") : gt("Show more")}
          </Button>
        )}
        <DialogPopup className="w-fit max-w-[95vw]" onKeyDown={keys}>
          <div className="space-y-3 p-4">
            <div className="pr-8">
              <DialogTitle>{name}</DialogTitle>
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

// Zoom about a point in the original window. The dialog always opens the untouched capture.
type Focus = readonly [zoom: number, x: number, y: number];
const focus = new Map<string, readonly Focus[]>([
  [
    "figcraft-classic",
    [
      [1.6, 50, 96],
      [1.6, 30, 4],
    ],
  ],
  ["photocraft-history", [[1.55, 36, 27]]],
  [
    "excalidraw-code",
    [
      [1.8, 50, 47],
      [1.8, 50, 47],
    ],
  ],
  [
    "excalidraw-dark",
    [
      [1.12, 50, 38],
      [1.12, 50, 38],
    ],
  ],
  [
    "photocraft-comments",
    [
      [2.15, 91, 47],
      [1.8, 33, 42],
    ],
  ],
  [
    "figcraft:agent-mentions",
    [
      [2, 60, 49],
      [2.2, 40, 79],
    ],
  ],
  [
    "photocraft:agent-mentions",
    [
      [2.85, 44, 77],
      [2.85, 44, 77],
    ],
  ],
  ["squoosh-batch", [[1.35, 15, 0]]],
  ["hyperframes-narration", [[2, 100, 19]]],
  ["pdfcraft-ocr", [[1.95, 100, 0]]],
  ["super-productivity-focus3", [[1.32, 65, 5]]],
  ["super-productivity-alltasks", [[1.38, 66, 0]]],
  ["super-productivity-freshstart", [[1.34, 65, 12]]],
  [
    "mail-priority-inbox",
    [
      [1.75, 0, 0],
      [1.85, 0, 0],
    ],
  ],
  [
    "mail-split-pane",
    [
      [1.14, 0, 0],
      [1.28, 0, 0],
    ],
  ],
  [
    "mail-compose-dock",
    [
      [2, 100, 100],
      [1.65, 60, 100],
    ],
  ],
  [
    "calendar-focus-blocks",
    [
      [1.26, 50, 100],
      [2.2, 100, 0],
    ],
  ],
  ["calendar-meeting-briefs", [[2.8, 100, 93]]],
  [
    "mail-unanswered-questions",
    [
      [1.85, 54, 96],
      [1.6, 55, 89],
    ],
  ],
  [
    "calendar-conflict-preview",
    [
      [1.6, 100, 40],
      [1.9, 100, 38],
    ],
  ],
  ["content-promise-checklist", [[1.6, 50, 15]]],
  [
    "merge-review-draft-tray",
    [
      [1.8, 100, 0],
      [1, 50, 16],
    ],
  ],
  [
    "opencode-review",
    [
      [1, 100, 0],
      [1.35, 100, 0],
    ],
  ],
  [
    "figcraft:alignment-grid",
    [
      [1.5, 15, 45],
      [1.6, 26, 35],
    ],
  ],
  ["mailspring:keyboard-palette", [[2, 50, 50]]],
  ["figcraft:original-tabs", [[2, 0, 0]]],
  [
    "inbox",
    [
      [2.4, 50, 50],
      [2.8, 0, 0],
    ],
  ],
  ["sidebar", [[3, 0, 0]]],
  ["rows", [[2.8, 0, 5]]],
]);

export function StoreScreenshot({
  src,
  modId,
  index = 0,
  alt,
  gallery = false,
}: {
  src: string;
  modId?: string | undefined;
  index?: number;
  alt: string;
  gallery?: boolean;
}) {
  const [zoom, x, y] = focus.get(modId ?? "")?.[index] ?? [1, 50, 0];
  const point = x + "% " + y + "%";
  return (
    <span className={gallery ? styles.galleryFrame : styles.featureFrame} data-mod={modId}>
      <span className={styles.capture}>
        <img
          src={src}
          alt={alt}
          className={cn(
            "size-full",
            modId && modId !== "local-assistant-mentions" && modId !== "browser-element-picker"
              ? "object-cover"
              : "object-contain",
          )}
          style={{
            objectPosition: point,
            transformOrigin: point,
            transform: "scale(" + zoom + ")",
          }}
        />
      </span>
    </span>
  );
}
