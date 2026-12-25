import { catalogFrame } from "./EditorThemeGuest.ts";

// Serialized into the offline guest. Chromium lets even a hidden or unfocused frame take the
// keyboard with focus(), so that only works while the frame has it. egui focuses its canvas once
// as it starts (or blurs back to body while hidden); focusing the canvas on window focus hands
// shortcuts right back to the editor when the shell or a click gives the frame the keyboard.
function installFocusGuard() {
  if (window.parent === window) return;
  const focus = HTMLElement.prototype.focus;
  HTMLElement.prototype.focus = function (this: HTMLElement, options?: FocusOptions) {
    if (document.hasFocus()) focus.call(this, options);
  };
  window.focus = () => {};
  window.addEventListener("focus", () => {
    const active = document.activeElement;
    if (!active || active === document.body || active === document.documentElement) {
      (
        document.querySelector<HTMLElement>("canvas[tabindex]") ??
        document.querySelector<HTMLElement>("canvas")
      )?.focus({ preventScroll: true });
    }
  });
}

// Every load of a pinned catalog entry page is guarded, whether or not the host controls it.
export function editorFocusScript(
  url: URL,
  app: { version: string; sha256: string },
  origin: string,
): string {
  if (!catalogFrame(url, app, origin)) return "";
  return `<script>(${installFocusGuard.toString()})();</script>`;
}
