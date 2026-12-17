import { source } from "./sourceClient";

/** The desktop's own minimum, so sidebar and chat stay comfortable when only they remain. */
const COMPANION_MIN_WIDTH = 640;
let widthBeforeShrink: number | null = null;

/** Narrows the window by the app pane's width. The desktop refuses fullscreen and maximized windows. */
export async function shrinkWindowByPane(paneWidth: number) {
  const reply = await source({
    action: "windowWidth",
    windowWidth: Math.max(window.outerWidth - paneWidth, COMPANION_MIN_WIDTH),
  });
  if (reply.windowWidth !== undefined && widthBeforeShrink === null)
    widthBeforeShrink = reply.windowWidth;
}

/** Gives back the width taken by `shrinkWindowByPane` once an app pane is showing again. */
export async function restoreWindowWidth() {
  if (widthBeforeShrink === null) return;
  const windowWidth = widthBeforeShrink;
  widthBeforeShrink = null;
  await source({ action: "windowWidth", windowWidth }).catch(() => undefined);
}
