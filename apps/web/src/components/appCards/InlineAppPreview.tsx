import { hideWorkspaceApp, type ShellAppEntry } from "@agent-native/shell";
import type { EnvironmentId } from "@t3tools/contracts";
import { inlineCardPreviewUrl } from "@t3tools/shared/alwaysOnPolicy";
import { IconAppWindow, IconArrowUpRight, IconPictureInPicture } from "@tabler/icons-react";
import { T, useGT } from "gt-react";
import { useState } from "react";

import {
  usePreviewWebviewSession,
  type PreviewWebviewSession,
} from "../../browser/previewWebviewConfigState";
import { Button } from "../ui/button";
import { Skeleton } from "../ui/skeleton";

export function InlineAppPreview({
  title,
  src,
  onPopOut,
  flush = false,
  session,
}: {
  readonly title: string;
  readonly src: string;
  readonly onPopOut?: (() => void) | undefined;
  readonly flush?: boolean | undefined;
  /** The desktop app's signed-in session for this app. Without one, the page loads in a sandboxed iframe. */
  readonly session?: PreviewWebviewSession | undefined;
}) {
  const gt = useGT();
  const [poppedOut, setPoppedOut] = useState(false);
  const previewSrc = inlineCardPreviewUrl(new URL(src, window.location.href).href);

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
      {window.desktopBridge && session?.status === "loading" ? (
        <Skeleton aria-label={title} shape="block" className="h-72 w-full" />
      ) : window.desktopBridge && session?.status === "failed" ? (
        <p role="alert" className="grid h-72 place-items-center px-4 text-sm text-muted-foreground">
          <T>Could not load this preview. Open it in the app instead.</T>
        </p>
      ) : window.desktopBridge && session?.status === "ready" ? (
        <webview
          key={session.partition}
          aria-label={title}
          src={previewSrc}
          partition={session.partition}
          {...({ allowpopups: "true" } as unknown as { readonly allowpopups?: boolean })}
          webpreferences="sandbox=yes,contextIsolation=yes,nodeIntegration=no"
          className="h-72 w-full bg-background"
        />
      ) : (
        <iframe
          title={title}
          src={previewSrc}
          sandbox="allow-same-origin allow-scripts allow-forms allow-popups"
          className="h-72 w-full bg-background"
        />
      )}
    </section>
  );
}

/** A card's app page, inline: on desktop, signed in through the desktop app's session for that app. */
export function CardAppPreview({
  entry,
  src,
  environmentId,
  onPopOut,
  flush,
}: {
  readonly entry: ShellAppEntry;
  readonly src: string;
  readonly environmentId: EnvironmentId | null | undefined;
  readonly onPopOut?: (() => void) | undefined;
  readonly flush?: boolean | undefined;
}) {
  if (!window.desktopBridge || !environmentId) {
    return (
      <InlineAppPreview title={entry.displayName} src={src} onPopOut={onPopOut} flush={flush} />
    );
  }
  return (
    <DesktopCardAppPreview
      entry={entry}
      src={src}
      environmentId={environmentId}
      onPopOut={onPopOut}
      flush={flush}
    />
  );
}

function DesktopCardAppPreview({
  entry,
  src,
  environmentId,
  onPopOut,
  flush,
}: {
  readonly entry: ShellAppEntry;
  readonly src: string;
  readonly environmentId: EnvironmentId;
  readonly onPopOut?: (() => void) | undefined;
  readonly flush?: boolean | undefined;
}) {
  const session = usePreviewWebviewSession(environmentId, entry.profileId);
  return (
    <InlineAppPreview
      title={entry.displayName}
      src={src}
      onPopOut={onPopOut}
      flush={flush}
      session={session}
    />
  );
}
