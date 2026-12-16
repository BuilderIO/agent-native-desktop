import { useState } from "react";
import { Button } from "../ui/button";
import { useGT } from "gt-react";
import { Maximize2Icon } from "lucide-react";
import { Dialog, DialogPopup, DialogTitle, DialogTrigger } from "../ui/dialog";
import { PickerComparison, PickerStep } from "./PickerComparison";
import { galleryImages } from "./StoreGallery";
import { cn } from "~/lib/utils";

// Keep the full, unmodified window available behind each close-up. Coordinates
// are in capture pixels so a narrower card never clips the control it explains.
const captures = {
  "simple-sidebar": [1024, 768, "0 96 256 266", "from-sky-100 to-indigo-400"],
  inbox: [2920, 1708, "948 535 1024 638", "from-amber-100 to-orange-400"],
  sidebar: [2920, 1708, "0 92 512 320", "from-violet-100 to-indigo-400"],
  "figcraft-comments": [2920, 1800, "1320 702 816 442", "from-indigo-200 to-violet-400"],
  "photocraft-comments": [2920, 1800, "744 337 760 380", "from-blue-200 to-sky-500"],
  "figcraft-classic": [1280, 800, "124 36 860 196", "from-emerald-100 to-teal-400"],
  "photocraft-history": [1440, 900, "320 94 540 483", "from-orange-100 to-rose-400"],
  "hyperframes-narration": [1440, 900, "1024 198 406 185", "from-amber-100 to-orange-400"],
  "excalidraw-code": [2720, 1588, "670 521 1380 519", "from-violet-100 to-indigo-400"],
  "pdfcraft-ocr": [1440, 900, "1010 74 378 300", "from-sky-100 to-blue-400"],
  "squoosh-batch": [2560, 1736, "129 18 1730 812", "from-fuchsia-100 to-pink-400"],
  "super-productivity-focus3": [2880, 1800, "760 200 1860 860", "from-sky-100 to-blue-400"],
  "super-productivity-alltasks": [2880, 1800, "820 120 1740 850", "from-indigo-100 to-violet-400"],
  "super-productivity-freshstart": [2880, 1800, "760 275 1860 865", "from-amber-100 to-orange-400"],
} as const;
export type ModCapture = keyof typeof captures | "browser-element-picker";

export function ModCover({ id, compact = false }: { id: ModCapture; compact?: boolean }) {
  if (id === "browser-element-picker") {
    return (
      <span className="relative block rounded-xl bg-linear-to-br from-muted via-accent/50 to-muted p-3 text-foreground group-focus-visible:ring-2 group-focus-visible:ring-inset group-focus-visible:ring-ring">
        <PickerComparison />
        {!compact && <Maximize2Icon className="absolute end-3 top-3 size-3.5" />}
      </span>
    );
  }
  const [width, height, viewBox, tint] = captures[id];
  const src = captureFrames(id).src;
  if (!src) return null;
  return (
    <span
      className={cn(
        "group relative flex w-full items-center justify-center overflow-hidden rounded-xl bg-linear-to-br p-4 group-focus-visible:ring-2 group-focus-visible:ring-inset group-focus-visible:ring-ring",
        compact ? "h-32" : "h-44 cursor-zoom-in @2xl:h-52",
        tint,
      )}
    >
      <svg
        viewBox={viewBox}
        aria-hidden="true"
        className="max-h-full max-w-full overflow-hidden rounded-lg shadow-lg"
      >
        <image href={src} width={width} height={height} />
      </svg>
      {!compact && (
        <span className="absolute right-2 bottom-2 rounded-full bg-black/60 p-1.5 text-white group-hover:bg-black/80">
          <Maximize2Icon className="size-3.5" />
        </span>
      )}
    </span>
  );
}

function captureFrames(id: ModCapture) {
  const guest = id === "inbox" || id === "sidebar";
  const frames = galleryImages(guest ? "needs-you" : id);
  return {
    before: !guest && frames?.length === 2 ? frames[0] : undefined,
    src: guest ? frames?.[id === "sidebar" ? 1 : 0] : frames?.at(-1),
  };
}

export function ModScreenshot({ id, name }: { id: ModCapture; name: string }) {
  const gt = useGT();

  const [showBefore, setShowBefore] = useState(false);
  const { src, before } = captureFrames(id);
  if (!src) return null;
  return (
    <Dialog
      onOpenChange={(open) => {
        if (open) setShowBefore(false);
      }}
    >
      <DialogTrigger
        aria-label={gt("Enlarge {name}", { name })}
        className="group w-full cursor-zoom-in"
      >
        <ModCover id={id} />
      </DialogTrigger>
      <DialogPopup className="w-fit max-w-[96vw]">
        <div className="space-y-3 p-4">
          <div className="flex flex-wrap items-center justify-between gap-2 pr-8">
            <DialogTitle>{name}</DialogTitle>
            {before && (
              <div className="flex gap-1">
                <Button
                  size="sm"
                  variant={showBefore ? "secondary" : "ghost"}
                  aria-pressed={showBefore}
                  onClick={() => setShowBefore(true)}
                >
                  {gt("Before")}
                </Button>
                <Button
                  size="sm"
                  variant={!showBefore ? "secondary" : "ghost"}
                  aria-pressed={!showBefore}
                  onClick={() => setShowBefore(false)}
                >
                  {gt("After")}
                </Button>
              </div>
            )}
          </div>
          {id === "browser-element-picker" && (
            <div className="mx-auto w-full max-w-md">
              <PickerStep before={showBefore} />
            </div>
          )}
          <img
            src={showBefore && before ? before : src}
            alt={name}
            className={cn(
              "mx-auto max-w-[88vw] rounded-md object-contain",
              id === "browser-element-picker" ? "max-h-[50vh]" : "max-h-[78vh]",
            )}
          />
        </div>
      </DialogPopup>
    </Dialog>
  );
}
