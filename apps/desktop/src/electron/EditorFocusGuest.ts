import { artcraftCatalog } from "@agent-native/shell/artcraftCatalog";

// Serialized into the offline guest. An egui editor calls focus() on its canvas as it starts, and
// Chromium lets a hidden frame's script take focus from the visible frame. A frame that has no size,
// is not painted (display, visibility or opacity) or has not yet reported itself shown keeps its
// focus() calls to itself; a person's later click or key still focuses it.
function installFocusGuard() {
  if (window.parent === window) return;
  let seen = false;
  const hidden = () => !window.innerWidth || !window.innerHeight || !seen;
  const focus = HTMLElement.prototype.focus;
  HTMLElement.prototype.focus = function (this: HTMLElement, options?: FocusOptions) {
    if (!hidden()) focus.call(this, options);
  };
  const own = window.focus;
  window.focus = function () {
    if (!hidden()) own.call(window);
  };
  // Version 2 of the observer also reports a frame that is hidden, transparent or covered.
  const options = { trackVisibility: true, delay: 100 } as IntersectionObserverInit;
  new IntersectionObserver((entries) => {
    const entry = entries[entries.length - 1] as { isIntersecting: boolean; isVisible?: boolean };
    seen = !!entry?.isIntersecting && !!entry.isVisible;
  }, options).observe(document.documentElement);
}

const guarded = new Set(["deckcraft", "gridcraft", "pdfcraft"]);

// Every load of a pinned entry page is guarded, whether or not the host controls it.
export function editorFocusScript(
  url: URL,
  app: { version: string; sha256: string },
  origin: string,
): string {
  const id = /^([a-z0-9-]+)\.artcraft\.invalid$/.exec(url.host)?.[1];
  const release = artcraftCatalog.find((item) => item.id === id)?.web;
  if (
    !id ||
    !guarded.has(id) ||
    release?.version !== app.version ||
    release.sha256 !== app.sha256 ||
    url.protocol !== new URL(origin).protocol ||
    (url.pathname !== "/" && url.pathname !== "/index.html")
  )
    return "";
  return `<script>(${installFocusGuard.toString()})();</script>`;
}
