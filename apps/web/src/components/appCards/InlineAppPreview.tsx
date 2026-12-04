import { hideWorkspaceApp } from "@agent-native/shell";
import { IconArrowUpRight, IconPictureInPicture } from "@tabler/icons-react";
import { T, useGT } from "gt-react";
import { useState } from "react";

import { Button } from "../ui/button";

export function InlineAppPreview({
  title,
  src,
  onPopOut,
}: {
  readonly title: string;
  readonly src: string;
  readonly onPopOut?: (() => void) | undefined;
}) {
  const gt = useGT();
  const [poppedOut, setPoppedOut] = useState(false);

  return (
    <section className="mt-4 overflow-hidden rounded-xl border border-border bg-muted/30">
      <div className="flex h-9 items-center justify-between gap-2 border-b border-border px-3">
        <span className="truncate text-xs font-medium text-muted-foreground">{title}</span>
        {poppedOut ? (
          <Button
            size="xs"
            variant="ghost"
            onClick={() => {
              hideWorkspaceApp();
              setPoppedOut(false);
            }}
            aria-label={gt("Show inline")}
          >
            <IconPictureInPicture aria-hidden="true" />
            <T>Show inline</T>
          </Button>
        ) : (
          <Button
            size="xs"
            variant="ghost"
            disabled={onPopOut === undefined}
            onClick={() => {
              onPopOut?.();
              setPoppedOut(onPopOut !== undefined);
            }}
            aria-label={gt("Open in workspace pane")}
          >
            <T>Open</T>
            <IconArrowUpRight aria-hidden="true" />
          </Button>
        )}
      </div>
      <iframe
        title={title}
        src={src}
        sandbox="allow-forms allow-scripts"
        className="h-56 w-full bg-card"
      />
    </section>
  );
}
