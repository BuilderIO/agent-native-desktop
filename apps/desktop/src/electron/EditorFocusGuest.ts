import { artcraftCatalog } from "@agent-native/shell/artcraftCatalog";

// Serialized into the offline guest. egui focuses its canvas as it starts, and Chromium lets even a
// hidden frame take focus that way. So a frame without a size, or not yet reported as painted,
// holds back focus() until it is. A call from the last moments then runs, because an editor that
// opens in front can focus before the first report; an older one is dropped.
function installFocusGuard() {
  if (window.parent === window) return;
  const recentMs = 3_000;
  let seen = false;
  let held: { element: HTMLElement; options: FocusOptions | undefined; at: number } | undefined;
  const hidden = () => !window.innerWidth || !window.innerHeight || !seen;
  const focus = HTMLElement.prototype.focus;
  HTMLElement.prototype.focus = function (this: HTMLElement, options?: FocusOptions) {
    if (!hidden()) focus.call(this, options);
    else held = { element: this, options, at: performance.now() };
  };
  const own = window.focus;
  window.focus = function () {
    if (!hidden()) own.call(window);
  };
  // Version 2 of the observer also reports a frame that is hidden, transparent or covered.
  const observe = { trackVisibility: true, delay: 100 } as IntersectionObserverInit;
  new IntersectionObserver((entries) => {
    const entry = entries[entries.length - 1] as { isIntersecting: boolean; isVisible?: boolean };
    seen = !!entry?.isIntersecting && !!entry.isVisible;
    if (hidden() || !held) return;
    const { element, options, at } = held;
    held = undefined;
    if (performance.now() - at <= recentMs) element.focus(options);
  }, observe).observe(document.documentElement);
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
