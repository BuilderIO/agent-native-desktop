import { observeResize } from "~/lib/observeResize";
import { cn } from "~/lib/utils";

// Let the browser find natural line breaks in the current language. Only an
// unbreakable run wider than the column will overflow at the design size.
function fitTitle(node: HTMLSpanElement | null) {
  if (!node) return;
  function fit() {
    if (!node?.clientWidth) return;
    node.style.fontSize = "";
    if (node.scrollWidth <= node.clientWidth) return;
    let size = parseFloat(getComputedStyle(node).fontSize);
    // Recheck after scaling for font hinting, tracking and optical sizing.
    for (let i = 0; i < 3 && node.scrollWidth > node.clientWidth; i++) {
      size *= (node.clientWidth - 1) / node.scrollWidth;
      node.style.fontSize = size + "px";
    }
  }
  let width = 0;
  const stop = observeResize(node, ([entry]) => {
    if (!entry || width === entry.contentRect.width) return;
    width = entry.contentRect.width;
    fit();
  });
  document.fonts.addEventListener("loadingdone", fit);
  return () => {
    stop();
    document.fonts.removeEventListener("loadingdone", fit);
  };
}

export function StoreTitle({
  children,
  className,
  id,
}: {
  children: string;
  className?: string | undefined;
  id?: string;
}) {
  return (
    <span
      key={children}
      ref={fitTitle}
      id={id}
      className={cn("block min-w-0 wrap-normal break-normal", className)}
    >
      {children}
    </span>
  );
}
