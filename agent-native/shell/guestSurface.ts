/**
 * The shell adopts the embedded app's surface colour (orchestrator 11/3 14:35: "The shell background must equal the
 * embedded app background exactly (computed style)"), because the guest apps keep their own tokens. Measured on the
 * installed 0.2.281 build the guests paint rgb(10, 10, 10) while the shell painted rgb(33, 33, 33) dark and
 * rgb(255, 255, 255) light, so the frame never matched the app beside it.
 */
export const GUEST_SURFACE_ATTRIBUTE = "data-guest-surface";
export const GUEST_SURFACE_VARIABLE = "--shell-app-surface";

/** Reads the colour the guest paints its page with; never guesses when the page has no opaque canvas. */
export const GUEST_SURFACE_PROBE =
  "(()=>{const b=getComputedStyle(document.body).backgroundColor;return b||''})()";

const OPAQUE_RGB =
  /^rgba?\(\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})\s*(?:,\s*(0?\.\d+|1|1\.0+)\s*)?\)$/i;

/** Only an opaque rgb/rgba colour may replace the shell background: a transparent or malformed answer would erase
 * the frame instead of matching it. */
export function parseGuestSurfaceColor(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const match = OPAQUE_RGB.exec(value.trim());
  if (!match) return null;
  const [r, g, b] = [Number(match[1]), Number(match[2]), Number(match[3])];
  if (r > 255 || g > 255 || b > 255) return null;
  const alpha = match[4] === undefined ? 1 : Number(match[4]);
  if (alpha !== 1) return null;
  return `rgb(${r}, ${g}, ${b})`;
}

/** Applies (or clears) the adopted surface on the host document. One attribute + one variable, so the CSS stays the
 * single place that decides which shell surfaces use it. */
type StylableElement = {
  setAttribute(name: string, value: string): void;
  removeAttribute(name: string): void;
  style: { setProperty(name: string, value: string): void; removeProperty(name: string): void };
};

export function applyGuestSurface(
  color: string | null,
  documentElement: StylableElement,
  // apps/web/index.html paints body from an inline bootstrap <style>, so the first paint is never white-on-dark. An
  // unlayered inline rule beats the bundled CSS, so the adopted colour has to be set on body itself as well.
  body: StylableElement | undefined = typeof document === "undefined" ? undefined : document.body,
): void {
  const normalized = parseGuestSurfaceColor(color);
  if (normalized === null) {
    documentElement.removeAttribute(GUEST_SURFACE_ATTRIBUTE);
    documentElement.style.removeProperty(GUEST_SURFACE_VARIABLE);
    body?.style.removeProperty("background-color");
    return;
  }
  documentElement.setAttribute(GUEST_SURFACE_ATTRIBUTE, normalized);
  documentElement.style.setProperty(GUEST_SURFACE_VARIABLE, normalized);
  body?.style.setProperty("background-color", normalized);
}

/** The slice of an Electron <webview> this needs: its own cross-origin document is readable only through
 * executeJavaScript, which the embedder may call. */
export interface SurfaceGuest {
  readonly executeJavaScript?: (code: string) => Promise<unknown>;
}

/** Reads the guest's canvas colour and hands it to the host document; a guest that cannot answer leaves the frame as
 * it was rather than painting a guess. */
export async function adoptGuestSurface(
  guest: SurfaceGuest,
  documentElement: Document["documentElement"] | undefined = typeof document === "undefined"
    ? undefined
    : document.documentElement,
): Promise<string | null> {
  const executeJavaScript = guest.executeJavaScript;
  if (typeof executeJavaScript !== "function" || documentElement === undefined) return null;
  let value: unknown;
  try {
    // Electron's webview methods are bound to their element; calling the extracted function throws
    // "Illegal invocation" and the frame silently kept its own colour.
    value = await guest.executeJavaScript?.(GUEST_SURFACE_PROBE);
  } catch {
    return null;
  }
  const applied = parseGuestSurfaceColor(value);
  applyGuestSurface(applied, documentElement);
  return applied;
}
