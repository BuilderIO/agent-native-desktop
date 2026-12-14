import styles from "./launcher-art.module.css";
import { useGT } from "gt-react";
import { useState } from "react";
import { ModPreviewArt } from "../onboarding/ModPreviewArt";
import { Button } from "../ui/button";
import { galleryImages } from "./StoreGallery";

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
  const [full, setFull] = useState(false);
  const images = galleryImages(modId);
  const compose = modId === "mail-compose-dock";
  if (!images)
    return (
      <ModPreviewArt
        modId={modId}
        className={detail ? "h-40 rounded-xl border" : "h-32 rounded-xl"}
      />
    );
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
          <Button
            size="sm"
            className="ml-auto"
            variant="ghost"
            aria-pressed={full}
            onClick={() => setFull(!full)}
          >
            {full ? gt("Zoom in") : gt("Show full window")}
          </Button>
        </div>
      ) : null}
      <div className={styles.mailShot} data-mod={modId}>
        <svg
          viewBox={full || before ? "0 0 1440 900" : compose ? "475 318 680 582" : "64 0 800 420"}
          role="img"
          aria-label={name}
          className={`block max-w-full rounded-t-md shadow-lg ${detail ? "max-h-72" : "h-32"}`}
        >
          <image href={images[before ? 0 : 1]} width="1440" height="900" />
        </svg>
      </div>
    </div>
  );
}
