/**
 * The shell adopts the embedded app's surface colour (orchestrator 11/3 14:35: "The shell background must equal the
 * embedded app background exactly (computed style)"), because the guest apps keep their own tokens. Measured on the
 * installed 0.2.281 build the guests paint rgb(10, 10, 10) while the shell painted rgb(33, 33, 33) dark and
 * rgb(255, 255, 255) light, so the frame never matched the app beside it.
 */
export const GUEST_SURFACE_ATTRIBUTE = "data-guest-surface";
export const GUEST_SURFACE_VARIABLE = "--shell-app-surface";
/** Text and hairline for shell chrome that sits directly ON the adopted surface; set here, consumed by index.css. */
export const GUEST_SURFACE_ON_SURFACE_VARIABLE = "--shell-app-on-surface";
export const GUEST_SURFACE_ON_SURFACE_MUTED_VARIABLE = "--shell-app-on-surface-muted";
export const GUEST_SURFACE_HAIRLINE_VARIABLE = "--shell-app-hairline";

/** Reads the colour the guest paints its visible top canvas with, resolving CSS Color Level 4 (oklch/lab/color-mix)
 * through a 1x1 canvas; never guesses when the page has no opaque canvas. */
export const GUEST_SURFACE_PROBE = `(async()=>{
  // dom-ready/first-paint can precede linked CSS and app theme hydration. Keep the host
  // on its current surface until stylesheets have loaded and two frames have painted.
  const stylesheets = Array.from(document.querySelectorAll('link[rel~="stylesheet"]'));
  const deadline = Date.now() + 4000;
  while (stylesheets.some((link) => !link.disabled && !link.sheet) && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  await new Promise((resolve) => setTimeout(resolve, 350));
  const canvas = document.createElement("canvas");
  canvas.width = 1;
  canvas.height = 1;
  const ctx = canvas.getContext("2d");
  const toOpaqueRgb = (color) => {
    if (!color || color === "transparent" || color === "none") return null;
    if (!ctx) return color;
    ctx.clearRect(0, 0, 1, 1);
    ctx.fillStyle = "rgba(0,0,0,0)";
    ctx.fillStyle = color;
    ctx.fillRect(0, 0, 1, 1);
    const d = ctx.getImageData(0, 0, 1, 1).data;
    if (d[3] < 250) return null;
    return "rgb(" + d[0] + ", " + d[1] + ", " + d[2] + ")";
  };
  const sampleAt = (x, y) => {
    if (!document.elementFromPoint) return null;
    let cur = document.elementFromPoint(x, y);
    while (cur && cur !== document.documentElement) {
      const rgb = toOpaqueRgb(getComputedStyle(cur).backgroundColor);
      if (rgb) return rgb;
      cur = cur.parentElement;
    }
    return null;
  };
  if (innerWidth > 0 && innerHeight > 0) {
    const samples = [
      sampleAt(Math.floor(innerWidth * 0.12), 4),
      sampleAt(Math.floor(innerWidth * 0.5), 4),
      sampleAt(Math.floor(innerWidth * 0.85), 4),
    ].filter(Boolean);
    if (samples.length > 0) {
      const counts = Object.create(null);
      let best = samples[0];
      let bestCount = 0;
      for (const c of samples) {
        counts[c] = (counts[c] || 0) + 1;
        if (counts[c] > bestCount) {
          bestCount = counts[c];
          best = c;
        }
      }
      return best;
    }
  }
  if (document.body) {
    const b = toOpaqueRgb(getComputedStyle(document.body).backgroundColor);
    if (b) return b;
  }
  if (document.documentElement) {
    const h = toOpaqueRgb(getComputedStyle(document.documentElement).backgroundColor);
    if (h) return h;
  }
  return "";
})()`;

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

/** The polarity of an adopted surface, so chrome sitting on it stays readable (0.179 luminance, as themePalette.ts). */
export function guestSurfaceTone(color: string | null): "dark" | "light" | null {
  const normalized = parseGuestSurfaceColor(color);
  if (normalized === null) return null;
  const match = OPAQUE_RGB.exec(normalized);
  if (match === null || match[1] === undefined || match[2] === undefined || match[3] === undefined)
    return null;
  const channel = (value: string) => {
    const c = Number(value) / 255;
    return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
  };
  const luminance =
    0.2126 * channel(match[1]) + 0.7152 * channel(match[2]) + 0.0722 * channel(match[3]);
  return luminance < 0.179 ? "dark" : "light";
}

/** The on-surface values each polarity needs; the light side mirrors the shell's own light chrome. */
const ON_SURFACE: Readonly<Record<"dark" | "light", Readonly<Record<string, string>>>> = {
  dark: {
    [GUEST_SURFACE_ON_SURFACE_VARIABLE]: "rgb(245 245 245)",
    [GUEST_SURFACE_ON_SURFACE_MUTED_VARIABLE]: "rgb(163 163 163)",
    [GUEST_SURFACE_HAIRLINE_VARIABLE]: "rgb(255 255 255 / 14%)",
  },
  light: {
    [GUEST_SURFACE_ON_SURFACE_VARIABLE]: "rgb(38 38 38)",
    [GUEST_SURFACE_ON_SURFACE_MUTED_VARIABLE]: "rgb(115 115 115)",
    [GUEST_SURFACE_HAIRLINE_VARIABLE]: "rgb(0 0 0 / 10%)",
  },
};

const settledSurfaces = new Map<string, string>();

export function cachedGuestSurface(key: string): string | null {
  return settledSurfaces.get(key) ?? null;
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
  const clearOnSurface = () => {
    for (const name of Object.keys(ON_SURFACE.dark)) documentElement.style.removeProperty(name);
  };
  if (normalized === null) {
    documentElement.removeAttribute(GUEST_SURFACE_ATTRIBUTE);
    documentElement.style.removeProperty(GUEST_SURFACE_VARIABLE);
    clearOnSurface();
    body?.style.removeProperty("background-color");
    return;
  }
  documentElement.setAttribute(GUEST_SURFACE_ATTRIBUTE, normalized);
  documentElement.style.setProperty(GUEST_SURFACE_VARIABLE, normalized);
  const tone = guestSurfaceTone(normalized);
  if (tone === null) clearOnSurface();
  else {
    for (const [name, value] of Object.entries(ON_SURFACE[tone]))
      documentElement.style.setProperty(name, value);
  }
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
  cacheKey?: string,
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
  if (applied !== null) {
    if (cacheKey) settledSurfaces.set(cacheKey, applied);
    applyGuestSurface(applied, documentElement);
  }
  return applied;
}
