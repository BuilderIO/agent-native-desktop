/**
 * Which colour the browser-window chrome (html, body, theme-color meta) is painted with: an open app's adopted
 * surface first, then the shell's theme-chrome, surface and body colours. The theme sync repaints html/body on every
 * theme change, so without this it overwrote the adopted app colour in dark mode.
 */
export function resolveChromeBackground(input: {
  readonly adoptedAppSurface: string | null | undefined;
  readonly themeChromeColor: string | null | undefined;
  readonly surfaceColor: string | null | undefined;
  readonly bodyColor: string | null | undefined;
}): string | null {
  const adopted = input.adoptedAppSurface?.trim();
  if (adopted) return adopted;
  return input.themeChromeColor ?? input.surfaceColor ?? input.bodyColor ?? null;
}
