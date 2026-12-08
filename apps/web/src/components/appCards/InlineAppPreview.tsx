import type { ShellAppEntry } from "@agent-native/shell";
import type { EnvironmentId } from "@t3tools/contracts";
import { inlineCardPreviewUrl } from "@t3tools/shared/alwaysOnPolicy";
import {
  clampInlineAppHeight,
  INLINE_APP_HEIGHT_MESSAGE,
  inlineAppHeightFromMessage,
} from "@t3tools/shared/inlineApp";
import { T } from "gt-react";
import { useState } from "react";

import {
  usePreviewWebviewSession,
  type PreviewWebviewSession,
} from "../../browser/previewWebviewConfigState";
import { measuredContentHeights, rememberContentHeight } from "../../lib/measuredContentHeights";
import { Skeleton } from "../ui/skeleton";

/** An app page in the chat, sized to its content. The app draws no chrome, and neither does this. */
export function InlineAppPreview({
  title,
  src,
  height,
  session,
}: {
  readonly title: string;
  readonly src: string;
  /** Used until the page reports its own height. */
  readonly height?: number | undefined;
  /** The desktop app's signed-in session for this app. Without one, the page loads in a sandboxed iframe. */
  readonly session?: PreviewWebviewSession | undefined;
}) {
  const previewSrc = inlineCardPreviewUrl(new URL(src, window.location.href).href);
  const [reported, setReported] = useState(() => measuredContentHeights.get(previewSrc));
  const receive = (data: unknown) => {
    const next = inlineAppHeightFromMessage(data);
    if (next === null) return;
    rememberContentHeight(previewSrc, next);
    setReported(next);
  };
  const listenToIframe = (frame: HTMLIFrameElement) => {
    const onMessage = (event: MessageEvent) => {
      if (event.source === frame.contentWindow) receive(event.data);
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  };
  const listenToWebview = (webview: HTMLElement) => {
    const onMessage = (event: Event) => {
      const { channel, args } = event as Event & {
        readonly channel?: string;
        readonly args?: ReadonlyArray<unknown>;
      };
      if (channel === INLINE_APP_HEIGHT_MESSAGE) receive(args?.[0]);
    };
    webview.addEventListener("ipc-message", onMessage);
    return () => webview.removeEventListener("ipc-message", onMessage);
  };

  return (
    <div
      className="isolate min-w-0 overflow-hidden rounded-xl border border-border/40 [clip-path:inset(0_round_var(--radius-xl))] [color-scheme:normal]"
      style={{ height: reported ?? clampInlineAppHeight(height) }}
    >
      {window.desktopBridge && session?.status === "loading" ? (
        <Skeleton aria-label={title} shape="block" className="size-full" />
      ) : window.desktopBridge && session?.status === "failed" ? (
        <p
          role="alert"
          className="grid size-full place-items-center px-4 text-sm text-muted-foreground"
        >
          <T>Could not load this preview. Open it in the app instead.</T>
        </p>
      ) : window.desktopBridge && session?.status === "ready" ? (
        <webview
          ref={listenToWebview}
          key={session.partition}
          aria-label={title}
          src={previewSrc}
          partition={session.partition}
          {...({ allowpopups: "true" } as unknown as { readonly allowpopups?: boolean })}
          webpreferences="sandbox=yes,contextIsolation=yes,nodeIntegration=no"
          className="size-full rounded-xl bg-background"
        />
      ) : (
        <iframe
          ref={listenToIframe}
          title={title}
          src={previewSrc}
          sandbox="allow-same-origin allow-scripts allow-forms allow-popups"
          className="size-full rounded-xl bg-background"
        />
      )}
    </div>
  );
}

interface CardAppPreviewProps {
  readonly entry: ShellAppEntry;
  readonly src: string;
  readonly height?: number | undefined;
}

/** A card's app page, inline: on desktop, signed in through the desktop app's session for that app. */
export function CardAppPreview({
  environmentId,
  ...props
}: CardAppPreviewProps & { readonly environmentId: EnvironmentId | null | undefined }) {
  if (!window.desktopBridge || !environmentId) {
    return (
      <InlineAppPreview title={props.entry.displayName} src={props.src} height={props.height} />
    );
  }
  return <DesktopCardAppPreview {...props} environmentId={environmentId} />;
}

function DesktopCardAppPreview({
  entry,
  src,
  height,
  environmentId,
}: CardAppPreviewProps & { readonly environmentId: EnvironmentId }) {
  const session = usePreviewWebviewSession(environmentId, entry.profileId);
  return <InlineAppPreview title={entry.displayName} src={src} height={height} session={session} />;
}
