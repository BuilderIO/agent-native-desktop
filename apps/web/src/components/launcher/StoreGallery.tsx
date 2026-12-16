import { StoreHighlights } from "./StoreHighlights";
import { useGT } from "gt-react";
import { ChevronLeftIcon, ChevronRightIcon, Maximize2Icon } from "lucide-react";
import { useState } from "react";
import { cn } from "~/lib/utils";
import { Button } from "../ui/button";
import { Dialog, DialogPopup, DialogTitle, DialogTrigger } from "../ui/dialog";
import { descriptionFor } from "./storeDescriptions";
import tiles from "./store-tiles.module.css";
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
          <p className="max-w-4xl text-base leading-relaxed text-foreground/85">{description}</p>
          <StoreHighlights id={id} />
        </section>
      ) : null}
    </>
  );
}

export function ScreenshotGallery({
  name,
  images,
  variant,
  previews,
}: {
  readonly name: string;
  readonly images: readonly string[];
  readonly variant: "app" | "mod";
  readonly previews?: readonly string[];
}) {
  const gt = useGT();
  const [index, setIndex] = useState(0);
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
    <div className="@container space-y-2" role="group" aria-label={gt("Screenshots")}>
      <h2 className="text-lg font-semibold tracking-tight">{gt("Screenshots")}</h2>
      <Dialog>
        <div className="flex snap-x snap-mandatory gap-4 overflow-x-auto px-1 pt-1 pb-2 [scrollbar-width:thin]">
          {images.map((src, i) => (
            <DialogTrigger
              key={label(i)}
              onClick={() => setIndex(i)}
              render={
                <button
                  type="button"
                  className={cn(
                    tiles.tile,
                    tiles[`tint${i % 3}`],
                    "group relative flex w-[92%] shrink-0 cursor-zoom-in snap-start justify-center overflow-hidden rounded-2xl focus-visible:inset-ring-2 focus-visible:inset-ring-ring only:mx-auto only:w-full",
                    mod ? "items-center p-3 @lg:p-5" : "items-end px-5 pt-5 @2xl:w-[46%]",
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
                if (next instanceof HTMLElement) {
                  event.preventDefault();
                  next.focus();
                  next.scrollIntoView({ block: "nearest", inline: "nearest" });
                }
              }}
            >
              <img
                src={previews?.[i] ?? src}
                alt={label(i)}
                className={
                  mod
                    ? "max-h-[48vh] w-auto min-w-0 max-w-full rounded-lg object-contain shadow-md"
                    : "aspect-[16/10] max-h-[48vh] w-full rounded-t-lg object-cover object-top shadow-md"
                }
              />
              <span className="absolute right-3 bottom-3 rounded-full bg-black/70 p-2 text-white opacity-0 transition-opacity group-hover:opacity-100 group-focus-visible:opacity-100">
                <Maximize2Icon className="size-4" />
              </span>
            </DialogTrigger>
          ))}
        </div>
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
