import styles from "./launcher-art.module.css";
import { useGT } from "gt-react";
import { useState } from "react";
import { ModPreviewArt } from "../onboarding/ModPreviewArt";
import { Button } from "../ui/button";
import { Dialog, DialogPopup, DialogTitle, DialogTrigger } from "../ui/dialog";
import { ModScreenshot } from "./ModScreenshot";
import { galleryImages } from "./StoreGallery";

const fullWindow = "0 0 1440 900";
export const guestCrops = new Set(["simple-sidebar", "browser-element-picker"]);
export const sidebarCrop = {
  tile: "0 96 256 266",
  width: 1024,
  height: 768,
  before: "0 310 256 266",
};
const closeUps = new Map<
  string,
  {
    tile: string;
    detail?: string;
    before?: string;
    width?: number;
    height?: number;
  }
>([
  ["simple-sidebar", sidebarCrop],
  ["mail-compose-dock", { tile: "475 318 680 582" }],
  ["mail-priority-inbox", { tile: "64 0 800 420" }],
  ["calendar-conflict-preview", { tile: "1167 258 262 89", detail: "1157 256 283 354" }],
  ["mail-unanswered-questions", { tile: "356 540 432 114", detail: "339 393 693 265" }],
  ["merge-review-draft-tray", { tile: "1035 134 271 98", detail: "1025 0 415 350" }],
]);

export function StoreModArt({
  modId,
  name,
  detail = false,
}: {
  modId: string;
  name: string;
  detail?: boolean;
}) {
  const gt = useGT();
  const [before, setBefore] = useState(false);
  if (modId === "browser-element-picker") return <ModScreenshot id={modId} name={name} />;
  const images = galleryImages(modId);
  const crop = closeUps.get(modId);
  const zoom = detail ? (crop?.detail ?? crop?.tile) : crop?.tile;
  if (!images || images.length < 2)
    return (
      <ModPreviewArt
        modId={modId}
        className={detail ? "h-40 rounded-xl border" : "h-32 rounded-xl"}
      />
    );
  const src = images[before ? 0 : 1];
  return (
    <div className="space-y-2">
      {detail ? (
        <div className="flex flex-wrap items-center gap-1">
          <Button
            size="sm"
            aria-pressed={before}
            variant={before ? "secondary" : "ghost"}
            onClick={() => setBefore(true)}
          >
            {gt("Before")}
          </Button>
          <Button
            size="sm"
            aria-pressed={!before}
            variant={!before ? "secondary" : "ghost"}
            onClick={() => setBefore(false)}
          >
            {gt("After")}
          </Button>
          <Dialog>
            <DialogTrigger render={<Button size="sm" className="ml-auto" variant="ghost" />}>
              {gt("Show full window")}
            </DialogTrigger>
            <DialogPopup className="w-fit max-w-[95vw]">
              <div className="space-y-3 p-4">
                <div className="pr-8">
                  <DialogTitle>
                    {name} · {before ? gt("Before") : gt("After")}
                  </DialogTitle>
                </div>
                <img
                  src={src}
                  alt={name}
                  className="mx-auto max-h-[78vh] max-w-[90vw] rounded-md object-contain"
                />
              </div>
            </DialogPopup>
          </Dialog>
        </div>
      ) : null}
      <div
        className={styles.modShot}
        data-inset={(!detail && !!crop?.detail) || undefined}
        data-mod={modId}
      >
        <svg
          viewBox={before ? (crop?.before ?? fullWindow) : (zoom ?? fullWindow)}
          role="img"
          aria-label={name}
          className={`block max-w-full rounded-t-md shadow-lg ${detail ? "max-h-72" : "h-28"}`}
        >
          <image href={src} width={crop?.width ?? 1440} height={crop?.height ?? 900} />
        </svg>
      </div>
    </div>
  );
}
