import { hideWorkspaceApp } from "@agent-native/shell";
import { IconArrowUpRight, IconPictureInPicture } from "@tabler/icons-react";
import { T, useGT } from "gt-react";
import { useState } from "react";

import { Button } from "../ui/button";

export function InlineAppPreview({
  title,
  src,
  onPopOut,
  flush = false,
  partition,
}: {
  readonly title: string;
  readonly src: string;
  readonly onPopOut?: (() => void) | undefined;
  readonly flush?: boolean | undefined;
  readonly partition?: string | undefined;
}) {
  const gt = useGT();
  const [poppedOut, setPoppedOut] = useState(false);
  const previewSrc = new URL(src, window.location.href);
  previewSrc.searchParams.set("embedded", "1");

  return (
    <section
      className={`${flush ? "-mx-5 mt-5" : "mt-4"} overflow-hidden bg-background [color-scheme:dark]`}
    >
      <div className="flex h-9 items-center justify-between gap-2 border-y border-border/60 px-3">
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
      {window.desktopBridge && partition ? (
        <webview
          key={partition}
          aria-label={title}
          src={previewSrc.href}
          partition={partition}
          {...({ allowpopups: "true" } as unknown as { readonly allowpopups?: boolean })}
          webpreferences="sandbox=yes,contextIsolation=yes,nodeIntegration=no"
          className="h-56 w-full bg-background [color-scheme:dark]"
        />
      ) : (
        <iframe
          title={title}
          src={previewSrc.href}
          sandbox="allow-same-origin allow-scripts allow-forms allow-popups"
          className="h-56 w-full bg-background [color-scheme:dark]"
        />
      )}
    </section>
  );
}
