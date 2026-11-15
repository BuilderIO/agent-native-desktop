import { useEffect, type RefObject } from "react";

const POPOVER_RESIZE_OVERLAY_SELECTOR = '[data-popover-resize-overlay="true"]';

function measurePopoverHeight(el: HTMLElement): number {
  const rect = el.getBoundingClientRect();
  const style = window.getComputedStyle(el);
  const borderY =
    Number.parseFloat(style.borderTopWidth || "0") +
    Number.parseFloat(style.borderBottomWidth || "0");

  const candidates = [rect.height, el.scrollHeight + borderY];

  const directChildOverflow = Array.from(el.children).reduce((total, child) => {
    if (!(child instanceof HTMLElement)) return total;
    return total + Math.max(0, child.scrollHeight - child.clientHeight);
  }, 0);
  candidates.push(el.scrollHeight + borderY + directChildOverflow);

  let lowestBottom = rect.bottom;
  for (const child of Array.from(el.querySelectorAll<HTMLElement>("*"))) {
    if (child.closest('[data-popover-overlay="true"]')) continue;
    const scrollRegion = child.closest<HTMLElement>("[data-popover-scroll-region]");
    if (scrollRegion) {
      if (scrollRegion !== child) continue;
      const regionRect = child.getBoundingClientRect();
      lowestBottom = Math.max(lowestBottom, regionRect.bottom);
      continue;
    }
    const childStyle = window.getComputedStyle(child);
    if (childStyle.display === "none") continue;
    const childRect = child.getBoundingClientRect();
    if (childRect.width === 0 && childRect.height === 0) continue;
    lowestBottom = Math.max(lowestBottom, childRect.bottom);

    const childBorderY =
      Number.parseFloat(childStyle.borderTopWidth || "0") +
      Number.parseFloat(childStyle.borderBottomWidth || "0");
    candidates.push(childRect.top - rect.top + child.scrollHeight + childBorderY);
  }
  candidates.push(lowestBottom - rect.top);

  for (const overlay of Array.from(
    document.querySelectorAll<HTMLElement>(POPOVER_RESIZE_OVERLAY_SELECTOR),
  )) {
    const overlayRect = overlay.getBoundingClientRect();
    const overlayStyle = window.getComputedStyle(overlay);
    const overlayBorderY =
      Number.parseFloat(overlayStyle.borderTopWidth || "0") +
      Number.parseFloat(overlayStyle.borderBottomWidth || "0");
    const overlayHeight = Math.max(overlayRect.height, overlay.scrollHeight + overlayBorderY);
    candidates.push(overlayRect.top - rect.top + overlayHeight + 8);
  }

  return Math.ceil(Math.max(...candidates));
}

export function usePopoverAutoSize(
  ref: RefObject<HTMLElement | null>,
  options: {
    disabled: boolean;
    width: number;
  },
  resize: (height: number) => Promise<unknown>,
): void {
  const { disabled, width } = options;

  useEffect(() => {
    const el = ref.current;
    if (!el || disabled) return;

    let animationFrame = 0;
    let settleTimer = 0;
    let lastHeight = 0;
    let lastWidth = 0;

    const push = () => {
      animationFrame = 0;
      const height = measurePopoverHeight(el);
      if (height > 0 && (Math.abs(height - lastHeight) >= 2 || Math.abs(width - lastWidth) >= 1)) {
        lastHeight = height;
        lastWidth = width;
        resize(height).catch(() => {});
      }
    };

    const schedule = () => {
      if (!animationFrame) {
        animationFrame = window.requestAnimationFrame(push);
      }
      window.clearTimeout(settleTimer);
      settleTimer = window.setTimeout(push, 80);
    };

    const resizeObserver = new ResizeObserver(schedule);
    const observeTree = () => {
      resizeObserver.disconnect();
      resizeObserver.observe(el);
      for (const child of Array.from(el.querySelectorAll<HTMLElement>("*"))) {
        resizeObserver.observe(child);
      }
      for (const overlay of Array.from(
        document.querySelectorAll<HTMLElement>(POPOVER_RESIZE_OVERLAY_SELECTOR),
      )) {
        resizeObserver.observe(overlay);
      }
    };

    const mutationObserver = new MutationObserver(() => {
      observeTree();
      schedule();
    });

    observeTree();
    mutationObserver.observe(el, {
      attributes: true,
      characterData: true,
      childList: true,
      subtree: true,
    });
    const portalObserver = new MutationObserver(() => {
      observeTree();
      schedule();
    });
    portalObserver.observe(document.body, {
      childList: true,
      subtree: true,
    });
    schedule();

    if (document.fonts) {
      document.fonts.ready.then(schedule).catch(() => {});
    }

    return () => {
      if (animationFrame) window.cancelAnimationFrame(animationFrame);
      window.clearTimeout(settleTimer);
      mutationObserver.disconnect();
      portalObserver.disconnect();
      resizeObserver.disconnect();
    };
  }, [disabled, ref, width, resize]);
}
