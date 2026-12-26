import {
  probeGuestFirstPaint,
  type FirstPaintGuest,
  type ShellAppEntry,
} from "@agent-native/shell";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { inlineCardPreviewUrl } from "@t3tools/shared/alwaysOnPolicy";
import {
  clampInlineAppHeight,
  INLINE_APP_HEIGHT_MESSAGE,
  INLINE_APP_THEME_MESSAGE,
  inlineAppHeightFromMessage,
  inlineAppThemeUpdate,
  type InlineAppColorScheme,
} from "@t3tools/shared/inlineApp";
import { T } from "gt-react";
import { useEffect, useEffectEvent, useRef, useState } from "react";

import {
  usePreviewWebviewSession,
  type PreviewWebviewSession,
} from "../../browser/previewWebviewConfigState";
import { useRenderedAppearance } from "../../hooks/useTheme";
import { measuredContentHeights, rememberContentHeight } from "../../lib/measuredContentHeights";
import { observeIntersection } from "../../lib/observeIntersection";
import { cn } from "../../lib/utils";
import { Skeleton } from "../ui/skeleton";
import { acquireInlinePreviewLoadSlot } from "./inlinePreviewLoadQueue";

/** Pre-buffer inline app previews one full viewport above and below the scroll viewport. */
export const INLINE_APP_PREBUFFER_ROOT_MARGIN = "100% 0px 100% 0px";
/** Brief grace window after load so the app's initial inline-height report lands before reveal. */
const INLINE_PREVIEW_SETTLE_AFTER_LOAD_MS = 250;
/** Safety deadline so a page that never reports height or load still reveals instead of stalling. */
const INLINE_PREVIEW_REVEAL_TIMEOUT_MS = 4_000;

type InlineAppWebviewElement = HTMLElement &
  FirstPaintGuest & {
    send?: (channel: string, ...args: ReadonlyArray<unknown>) => void;
  };

function inlinePreviewTargetOrigin(url: string): string | null {
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
    return parsed.origin;
  } catch {
    return null;
  }
}

function sendThemeToIframe(
  frame: HTMLIFrameElement,
  previewSrc: string,
  theme: InlineAppColorScheme,
): void {
  const targetWindow = frame.contentWindow;
  if (!targetWindow) return;
  const targetOrigin = inlinePreviewTargetOrigin(previewSrc);
  const payload = inlineAppThemeUpdate(theme);
  try {
    if (targetOrigin !== null) {
      targetWindow.postMessage(payload, targetOrigin);
    } else if (previewSrc.startsWith("data:")) {
      targetWindow.postMessage(payload, "*");
    }
  } catch {
    // Frame may still be navigating or detached.
  }
}

function sendThemeToWebview(webview: InlineAppWebviewElement, theme: InlineAppColorScheme): void {
  if (typeof webview.send !== "function") return;
  try {
    webview.send(INLINE_APP_THEME_MESSAGE, inlineAppThemeUpdate(theme));
  } catch {
    // Newly attached Electron webviews throw if send() runs before dom-ready.
  }
}

function findScrollRoot(element: Element): Element | null {
  let current = element.parentElement;
  while (current && current !== document.documentElement && current !== document.body) {
    const overflowY = window.getComputedStyle(current).overflowY;
    if (overflowY === "auto" || overflowY === "scroll" || overflowY === "overlay") {
      return current;
    }
    current = current.parentElement;
  }
  return null;
}

function isWithinPrebufferViewport(element: Element, root: Element | null): boolean {
  const rect = element.getBoundingClientRect();
  if (rect.width === 0 && rect.height === 0) return false;
  if (root) {
    const rootRect = root.getBoundingClientRect();
    if (rootRect.height <= 0) return true;
    return (
      rect.bottom >= rootRect.top - rootRect.height && rect.top <= rootRect.bottom + rootRect.height
    );
  }
  const viewportHeight = window.innerHeight || document.documentElement.clientHeight;
  if (viewportHeight <= 0) return true;
  return rect.bottom >= -viewportHeight && rect.top <= viewportHeight * 2;
}

function InlineAppEmbed({
  title,
  normalizedSrc,
  resolvedTheme,
  partition,
  revealed,
  onHeight,
  onReveal,
  onFail,
}: {
  readonly title: string;
  readonly normalizedSrc: string;
  readonly resolvedTheme: InlineAppColorScheme;
  readonly partition: string | null;
  readonly revealed: boolean;
  readonly onHeight: (height: number) => void;
  readonly onReveal: () => void;
  readonly onFail: () => void;
}) {
  // Capture the color scheme at mount so live theme toggles push messages instead of reloading.
  const [initialColorScheme] = useState<InlineAppColorScheme>(() => resolvedTheme);
  const previewSrc = inlineCardPreviewUrl(normalizedSrc, { colorScheme: initialColorScheme });

  const iframeRef = useRef<HTMLIFrameElement | null>(null);
  const webviewRef = useRef<InlineAppWebviewElement | null>(null);
  const lastPushedThemeRef = useRef<InlineAppColorScheme>(initialColorScheme);

  const readResolvedTheme = useEffectEvent(() => resolvedTheme);
  const handleHeight = useEffectEvent((data: unknown): boolean => {
    const next = inlineAppHeightFromMessage(data);
    if (next === null) return false;
    onHeight(next);
    return true;
  });
  const handleReveal = useEffectEvent(onReveal);
  const handleFail = useEffectEvent(onFail);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- pushes live Desktop theme updates into the mounted guest webview/iframe without reloading it
  useEffect(() => {
    if (lastPushedThemeRef.current === resolvedTheme) return;
    lastPushedThemeRef.current = resolvedTheme;
    if (partition !== null) {
      if (webviewRef.current) sendThemeToWebview(webviewRef.current, resolvedTheme);
      return;
    }
    if (iframeRef.current) {
      sendThemeToIframe(iframeRef.current, previewSrc, resolvedTheme);
    }
  }, [partition, previewSrc, resolvedTheme]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- attaches guest lifecycle, height, and load-time theme listeners to the mounted webview/iframe
  useEffect(() => {
    if (partition !== null) {
      const webview = webviewRef.current;
      if (!webview) return;
      let active = true;
      let settleTimer: ReturnType<typeof setTimeout> | undefined;
      let paintProbed = false;
      const reveal = () => {
        if (!active) return;
        if (settleTimer !== undefined) {
          clearTimeout(settleTimer);
          settleTimer = undefined;
        }
        handleReveal();
      };
      const scheduleReveal = () => {
        if (!active || settleTimer !== undefined) return;
        settleTimer = setTimeout(reveal, INLINE_PREVIEW_SETTLE_AFTER_LOAD_MS);
      };
      const deadlineTimer = setTimeout(reveal, INLINE_PREVIEW_REVEAL_TIMEOUT_MS);
      const onMessage = (event: Event) => {
        const { channel, args } = event as Event & {
          readonly channel?: string;
          readonly args?: ReadonlyArray<unknown>;
        };
        if (channel === INLINE_APP_HEIGHT_MESSAGE && handleHeight(args?.[0])) {
          reveal();
        }
      };
      const onLoadSignal = () => {
        if (!active) return;
        const currentTheme = readResolvedTheme();
        lastPushedThemeRef.current = currentTheme;
        sendThemeToWebview(webview, currentTheme);
        if (paintProbed) return;
        paintProbed = true;
        if (typeof webview.executeJavaScript === "function") {
          void probeGuestFirstPaint(webview, {
            timeoutMs: INLINE_PREVIEW_REVEAL_TIMEOUT_MS,
            isCurrent: () => active,
          }).then(() => {
            scheduleReveal();
          });
          return;
        }
        scheduleReveal();
      };
      const onFailLoad = (event: Event) => {
        const { isMainFrame, errorCode } = event as Event & {
          readonly isMainFrame?: boolean;
          readonly errorCode?: number;
        };
        // ERR_ABORTED (-3) is triggered by normal redirects/navigations.
        if (isMainFrame === false || errorCode === -3) return;
        active = false;
        clearTimeout(deadlineTimer);
        if (settleTimer !== undefined) clearTimeout(settleTimer);
        handleFail();
      };
      webview.addEventListener("ipc-message", onMessage);
      webview.addEventListener("did-finish-load", onLoadSignal);
      webview.addEventListener("dom-ready", onLoadSignal);
      webview.addEventListener("did-fail-load", onFailLoad);
      return () => {
        active = false;
        clearTimeout(deadlineTimer);
        if (settleTimer !== undefined) clearTimeout(settleTimer);
        webview.removeEventListener("ipc-message", onMessage);
        webview.removeEventListener("did-finish-load", onLoadSignal);
        webview.removeEventListener("dom-ready", onLoadSignal);
        webview.removeEventListener("did-fail-load", onFailLoad);
      };
    }

    const frame = iframeRef.current;
    if (!frame) return;
    let active = true;
    let settleTimer: ReturnType<typeof setTimeout> | undefined;
    const reveal = () => {
      if (!active) return;
      if (settleTimer !== undefined) {
        clearTimeout(settleTimer);
        settleTimer = undefined;
      }
      handleReveal();
    };
    const scheduleReveal = () => {
      if (!active || settleTimer !== undefined) return;
      settleTimer = setTimeout(reveal, INLINE_PREVIEW_SETTLE_AFTER_LOAD_MS);
    };
    const deadlineTimer = setTimeout(reveal, INLINE_PREVIEW_REVEAL_TIMEOUT_MS);
    const onMessage = (event: MessageEvent) => {
      if (event.source === frame.contentWindow && handleHeight(event.data)) {
        reveal();
      }
    };
    const onLoad = () => {
      const currentTheme = readResolvedTheme();
      lastPushedThemeRef.current = currentTheme;
      sendThemeToIframe(frame, previewSrc, currentTheme);
      scheduleReveal();
    };
    window.addEventListener("message", onMessage);
    frame.addEventListener("load", onLoad);
    return () => {
      active = false;
      clearTimeout(deadlineTimer);
      if (settleTimer !== undefined) clearTimeout(settleTimer);
      window.removeEventListener("message", onMessage);
      frame.removeEventListener("load", onLoad);
    };
  }, [partition, previewSrc]);

  if (partition !== null) {
    return (
      <webview
        ref={webviewRef}
        aria-label={title}
        src={previewSrc}
        partition={partition}
        {...({ allowpopups: "true" } as unknown as { readonly allowpopups?: boolean })}
        webpreferences="sandbox=yes,contextIsolation=yes,nodeIntegration=no"
        className={cn(
          "size-full rounded-xl bg-background transition-opacity duration-150",
          revealed ? "opacity-100" : "opacity-0",
        )}
      />
    );
  }

  return (
    <iframe
      ref={iframeRef}
      title={title}
      src={previewSrc}
      // oxlint-disable-next-line react/iframe-missing-sandbox -- Embedded local workspace app needs scripts and its own origin storage.
      sandbox="allow-same-origin allow-scripts allow-forms allow-popups"
      className={cn(
        "size-full rounded-xl bg-background transition-opacity duration-150",
        revealed ? "opacity-100" : "opacity-0",
      )}
    />
  );
}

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
  const resolvedTheme = useRenderedAppearance();
  const normalizedSrc = new URL(src, window.location.href).href;
  const basePreviewSrc = inlineCardPreviewUrl(normalizedSrc);
  const isDesktop = Boolean(window.desktopBridge);
  const sessionLoading = isDesktop && session?.status === "loading";
  const sessionFailed = isDesktop && session?.status === "failed";
  const partition = isDesktop && session?.status === "ready" ? session.partition : null;
  const embedKey = `${basePreviewSrc}\u0000${partition ?? ""}`;

  const [inBuffer, setInBuffer] = useState(() => typeof IntersectionObserver === "undefined");
  const [grantedKey, setGrantedKey] = useState<string | null>(null);
  const [revealedKey, setRevealedKey] = useState<string | null>(null);
  const [failedKey, setFailedKey] = useState<string | null>(null);
  const [reported, setReported] = useState<{
    readonly src: string;
    readonly height: number;
  } | null>(() => {
    const cached = measuredContentHeights.get(basePreviewSrc);
    return cached === undefined ? null : { src: basePreviewSrc, height: cached };
  });

  const revealed = revealedKey === embedKey;
  const loadFailed = failedKey === embedKey;
  const wantsSlot = inBuffer && !sessionFailed && !sessionLoading;
  const embedReadyToMount = wantsSlot && grantedKey === embedKey && !loadFailed;
  const resolvedHeight =
    (reported?.src === basePreviewSrc
      ? reported.height
      : measuredContentHeights.get(basePreviewSrc)) ?? clampInlineAppHeight(height);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- acquires a bounded concurrent load slot while booting and releases it on reveal or unmount
  useEffect(() => {
    if (!wantsSlot || revealed || loadFailed) return;
    return acquireInlinePreviewLoadSlot(() => {
      setGrantedKey(embedKey);
    });
  }, [embedKey, loadFailed, revealed, wantsSlot]);

  const observeContainer = (container: HTMLDivElement) => {
    if (inBuffer) return;
    const root = findScrollRoot(container);
    const stop = observeIntersection(
      container,
      (entry) => {
        if (entry.isIntersecting) setInBuffer(true);
      },
      { root, rootMargin: INLINE_APP_PREBUFFER_ROOT_MARGIN },
    );
    if (isWithinPrebufferViewport(container, root)) {
      setInBuffer(true);
    }
    return stop;
  };

  return (
    <div
      ref={observeContainer}
      className="relative isolate min-w-0 overflow-hidden rounded-xl border border-border/40 bg-card [clip-path:inset(0_round_var(--radius-xl))] [color-scheme:normal]"
      style={{ height: resolvedHeight }}
    >
      {sessionFailed || loadFailed ? (
        <p
          role="alert"
          className="grid size-full place-items-center px-4 text-sm text-muted-foreground"
        >
          <T>Could not load this preview. Open it in the app instead.</T>
        </p>
      ) : (
        <>
          {embedReadyToMount ? (
            <InlineAppEmbed
              key={embedKey}
              title={title}
              normalizedSrc={normalizedSrc}
              resolvedTheme={resolvedTheme}
              partition={partition}
              revealed={revealed}
              onHeight={(next) => {
                rememberContentHeight(basePreviewSrc, next);
                setReported({ src: basePreviewSrc, height: next });
              }}
              onReveal={() => setRevealedKey(embedKey)}
              onFail={() => setFailedKey(embedKey)}
            />
          ) : null}
          {!revealed ? (
            <Skeleton
              aria-label={title}
              shape="block"
              data-preview-loading="true"
              className="pointer-events-none absolute inset-0 size-full"
            />
          ) : null}
        </>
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
  if (!window.desktopBridge) {
    return (
      <InlineAppPreview title={props.entry.displayName} src={props.src} height={props.height} />
    );
  }
  if (!environmentId) {
    return (
      <InlineAppPreview
        title={props.entry.displayName}
        src={props.src}
        height={props.height}
        session={{ status: "loading" }}
      />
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
