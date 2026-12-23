import { useGT } from "gt-react";
import { PauseIcon, PlayIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import {
  attachVideo,
  type StoreClip,
} from "../../../../../agent-native/upstream/packages/mods/desktop/store/videoPlayback";
import { Button } from "../ui/button";
import { cn } from "~/lib/utils";
export type { StoreClip };

export function StoreVideo({
  clip: { src, width, height },
  poster,
  alt,
  tile = false,
}: {
  clip: StoreClip;
  poster: string;
  alt: string;
  tile?: boolean;
}) {
  const gt = useGT();
  const video = useRef<HTMLVideoElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const [paused, setPaused] = useState(true);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Observe the video and its pause button until the clip changes or unmounts.
  useEffect(() => {
    if (video.current && button.current)
      return attachVideo(video.current, src, button.current, setPaused);
  }, [src]);
  return (
    <span
      style={{ aspectRatio: width / height }}
      className="relative block w-full rounded-[inherit]"
    >
      <img
        src={poster}
        alt={alt}
        className="absolute inset-0 size-full rounded-[inherit] object-cover"
      />
      <video
        ref={video}
        muted
        playsInline
        loop
        preload="none"
        aria-hidden="true"
        disablePictureInPicture
        className="pointer-events-none absolute inset-0 size-full rounded-[inherit] bg-card object-contain opacity-0 data-playing:opacity-100"
      />
      <span
        className={cn(
          "pointer-events-auto absolute top-2 end-2 z-20",
          tile &&
            "opacity-0 group-hover:opacity-100 focus-within:opacity-100 [@media(hover:none)]:opacity-100",
        )}
      >
        <Button
          ref={button}
          hidden
          type="button"
          size="icon-sm-pill"
          variant="media-close"
          className="sm:size-8"
          aria-label={paused ? gt`Resume` : gt`Pause`}
        >
          {paused ? (
            <PlayIcon fill="currentColor" className="size-4" />
          ) : (
            <PauseIcon fill="currentColor" className="size-4" />
          )}
        </Button>
      </span>
    </span>
  );
}
