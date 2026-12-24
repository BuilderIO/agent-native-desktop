import { artcraftCatalog } from "@agent-native/shell/artcraftCatalog";

// Serialized into the offline guest. Chromium lets even a hidden frame take the keyboard with focus(),
// so that only works while the frame has it. egui focuses itself once, as it starts; if that was too
// early, its canvas is focused when the shell or a click hands the frame the keyboard.
function installFocusGuard() {
  if (window.parent === window) return;
  const focus = HTMLElement.prototype.focus;
  HTMLElement.prototype.focus = function (this: HTMLElement, options?: FocusOptions) {
    if (document.hasFocus()) focus.call(this, options);
  };
  window.focus = () => {};
  window.addEventListener("focus", () => {
    if (document.activeElement === document.body) document.querySelector("canvas")?.focus();
  });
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
