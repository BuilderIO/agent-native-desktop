import { hideWorkspaceApp } from "@agent-native/shell";
import { IconAppWindow, IconArrowUpRight, IconPictureInPicture } from "@tabler/icons-react";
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
  if (previewSrc.protocol === "http:" || previewSrc.protocol === "https:") {
    previewSrc.searchParams.set("embedded", "1");
  }

  return (
    <section
      className={`${flush ? "mt-3" : "mt-4"} min-w-0 overflow-hidden rounded-lg bg-muted/35 [color-scheme:normal]`}
    >
      <div className="flex min-h-9 items-center justify-between gap-2 border-b border-border/60 px-3">
        <span className="flex min-w-0 items-center gap-2 truncate text-xs font-medium text-muted-foreground">
          <IconAppWindow aria-hidden="true" className="size-3.5 shrink-0 opacity-70" />
          <span className="truncate">{title}</span>
        </span>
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
          className="h-72 w-full bg-background"
        />
      ) : (
        <iframe
          title={title}
          src={previewSrc.href}
          sandbox="allow-same-origin allow-scripts allow-forms allow-popups"
          className="h-72 w-full bg-background"
        />
      )}
    </section>
  );
}
