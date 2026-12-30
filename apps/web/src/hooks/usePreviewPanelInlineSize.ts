import { useState } from "react";

import { type ResizableWidthHandlers, useResizableWidth } from "./useResizableWidth";
import { THREAD_MAIN_CONTENT_MIN_WIDTH } from "../components/threadSidebarWidth";
import { observeResize } from "../lib/observeResize";

export interface PreviewPanelInlineSize {
  readonly width: number;
  readonly handlers: ResizableWidthHandlers;
  /** Ref-callback body for the panel host: measures the row the panel shares. */
  readonly observeRow: (host: HTMLElement) => () => void;
}

const PREVIEW_PANEL_WIDTH_STORAGE_KEY = "t3code:preview-panel-width";
const PREVIEW_PANEL_MIN_WIDTH = 360;
const PREVIEW_PANEL_MAX_WIDTH_FRACTION = 0.7;
/** Keep the chat readable while an app is open beside it. */
export const SIBLING_COLUMN_MIN_WIDTH = 320;
const PREVIEW_PANEL_DEFAULT_WIDTH = 540;
/** A panel that is the main surface opens to this share of the window, leaving a sidebar for chat. */
const PREVIEW_PANEL_PRIMARY_DEFAULT_FRACTION = 0.62;

export function usePreviewPanelInlineSize(
  options: {
    readonly enabled?: boolean | undefined;
    readonly widthStorageKey?: string | undefined;
    readonly defaultWidth?: number | undefined;
    /** The panel is the main surface (the browser app), so it defaults to most of the window. */
    readonly primary?: boolean | undefined;
    readonly container?: HTMLElement | null | undefined;
  } = {},
): PreviewPanelInlineSize {
  const enabled = options.enabled ?? true;
  const container = options.container;
  const initialRowWidth = typeof window === "undefined" ? 1280 : window.innerWidth;
  const [rowWidth, setRowWidth] = useState(initialRowWidth);
  const minWidth = container ? resolvePreviewPanelMinWidth(rowWidth) : PREVIEW_PANEL_MIN_WIDTH;
  const [maxWidth, setMaxWidth] = useState(() =>
    getPreviewPanelMaxWidth(initialRowWidth, container ? initialRowWidth : undefined),
  );
  const [comfortableWidth, setComfortableWidth] = useState(Infinity);
  const storageKey = options.widthStorageKey ?? PREVIEW_PANEL_WIDTH_STORAGE_KEY;
  const primary = options.primary === true;
  // Resize may shrink the default, but changing panels starts a fresh measurement.
  const nextDefaultWidth =
    options.defaultWidth ??
    (primary
      ? Math.max(
          PREVIEW_PANEL_DEFAULT_WIDTH,
          Math.round(rowWidth * PREVIEW_PANEL_PRIMARY_DEFAULT_FRACTION),
        )
      : PREVIEW_PANEL_DEFAULT_WIDTH);
  const [panel, setPanel] = useState({ storageKey, primary, defaultWidth: nextDefaultWidth });
  if (
    panel.storageKey !== storageKey ||
    panel.primary !== primary ||
    nextDefaultWidth < panel.defaultWidth
  ) {
    setPanel({ storageKey, primary, defaultWidth: nextDefaultWidth });
  }
  const { defaultWidth } = panel;
  const { width, keepWidth, handlers } = useResizableWidth({
    storageKey,
    defaultWidth,
    minWidth,
    maxWidth,
    // The browser is the main surface. Only a secondary panel reserves a full chat column.
    softMaxWidth: primary ? undefined : Math.max(defaultWidth, comfortableWidth),
    edge: "left",
  });
  const observeRow = (host: HTMLElement) => {
    const row = enabled ? (container === undefined ? host.parentElement : container) : null;
    // The panel's own window: a thread pop-out has its own width.
    const view = host.ownerDocument.defaultView ?? window;
    // Only the derived caps are stored: the row resizes every frame of a sidebar
    // drag, but unchanged caps skip re-rendering the owner.
    let rowWidth: number | undefined;
    let viewportWidth = Infinity;
    const updateMaxWidth = () => {
      viewportWidth = view.innerWidth;
      const nextMaxWidth = getPreviewPanelMaxWidth(viewportWidth, rowWidth);
      setMaxWidth(nextMaxWidth);
      if (rowWidth === undefined) return;
      // Past the hard cap it changes nothing.
      setComfortableWidth(
        Math.min(nextMaxWidth, Math.floor(rowWidth) - THREAD_MAIN_CONTENT_MIN_WIDTH),
      );
    };
    let frame = 0;
    const onResize = () => {
      // Runs before the wider row is measured, while the old width is still rendered.
      if (view.innerWidth > viewportWidth) keepWidth();
      if (frame !== 0) return;
      frame = view.requestAnimationFrame(() => {
        frame = 0;
        updateMaxWidth();
      });
    };
    view.addEventListener("resize", onResize);
    // The first observation is flushed before paint, so the width is clamped without an
    // over-wide flash and without forcing layout from the ref callback (a row clientWidth read).
    let stopObserving: (() => void) | undefined;
    if (row) {
      stopObserving = observeResize(row, (entries) => {
        const entry = entries.at(-1);
        if (!entry) return;
        rowWidth = entry.contentRect.width;
        setRowWidth(rowWidth);
        updateMaxWidth();
      });
    } else {
      updateMaxWidth();
    }
    return () => {
      view.removeEventListener("resize", onResize);
      if (frame !== 0) view.cancelAnimationFrame(frame);
      stopObserving?.();
    };
  };
  return { width, handlers, observeRow };
}

export function resolvePreviewPanelMinWidth(containerWidth: number): number {
  return Math.min(PREVIEW_PANEL_MIN_WIDTH, Math.max(0, containerWidth - SIBLING_COLUMN_MIN_WIDTH));
}

export function getPreviewPanelMaxWidth(viewportWidth: number, containerWidth?: number): number {
  const fractionCap = Math.floor(viewportWidth * PREVIEW_PANEL_MAX_WIDTH_FRACTION);
  const containerCap =
    containerWidth === undefined ? Infinity : Math.floor(containerWidth) - SIBLING_COLUMN_MIN_WIDTH;
  // Keep max >= min; an inverted clamp would overwrite the saved width on drag end.
  const minWidth = resolvePreviewPanelMinWidth(containerWidth ?? viewportWidth);
  return Math.max(minWidth, Math.min(fractionCap, containerCap));
}
