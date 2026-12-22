// oxlint-disable effecttsgo/global-date -- the source stamps the title with the current date, so the port does too.
// Source templates/clips/desktop/src/lib/recording-title.ts (pin 810b9e08): the recorder names itself after the
// window you are recording ("Figma - Design file - 8 November 2026") instead of a fixed label. The port always
// opened with "Desktop recording", so every clip in the library carried the same title.
//
// Only `active_window_context` is platform-specific on the source side; everything else is pure, so it lives
// here and is checked against the source's own behaviour with generated inputs in CaptureTitle.test.ts.
const BROWSER_APPS = new Set([
  "arc",
  "brave browser",
  "brave",
  "chrome",
  "google chrome",
  "microsoft edge",
  "edge",
  "safari",
  "firefox",
]);

export type CaptureTitleDisplaySurface = "browser" | "monitor" | "window";

export interface CaptureTitleContext {
  appName?: string | null | undefined;
  windowTitle?: string | null | undefined;
  displaySurface: CaptureTitleDisplaySurface;
  mode: "screen" | "screen-camera" | "camera";
  now?: Date;
}

export interface CaptureTitle {
  title: string;
  titleSource: "context";
  sourceAppName: string | null;
  sourceWindowTitle: string | null;
}

function cleanTitlePart(value: string | null | undefined): string | null {
  const cleaned = (value ?? "")
    .replace(/\s+/g, " ")
    .replace(/^["']+|["']+$/g, "")
    .trim();
  if (!cleaned) return null;
  return cleaned.slice(0, 160);
}

function stripBrowserSuffix(value: string): string {
  return value
    .replace(
      /\s+-\s+(Google Chrome|Chrome|Brave Browser|Brave|Microsoft Edge|Edge|Safari|Firefox)$/i,
      "",
    )
    .trim();
}

function sameTitle(a: string, b: string): boolean {
  return a.localeCompare(b, undefined, { sensitivity: "accent" }) === 0;
}

function fallbackSubject(
  displaySurface: CaptureTitleDisplaySurface,
  mode: CaptureTitleContext["mode"],
) {
  if (mode === "camera") return "Camera recording";
  if (displaySurface === "browser") return "Browser tab";
  if (displaySurface === "window") return "Window recording";
  return "Screen recording";
}

function formatFriendlyDate(date: Date): string {
  return new Intl.DateTimeFormat("en-GB", {
    day: "numeric",
    month: "long",
    year: "numeric",
  }).format(date);
}

export function buildCaptureTitle(context: CaptureTitleContext): CaptureTitle {
  const cleanApp = cleanTitlePart(context.appName);
  const cleanWindow = cleanTitlePart(context.windowTitle);
  const appLower = cleanApp?.toLowerCase() ?? "";
  let subject: string | null;
  if (cleanWindow && BROWSER_APPS.has(appLower)) subject = stripBrowserSuffix(cleanWindow);
  else if (cleanApp && cleanWindow && !sameTitle(cleanApp, cleanWindow))
    subject = `${cleanApp} - ${cleanWindow}`;
  else subject = cleanWindow ?? cleanApp;
  const resolved = subject || fallbackSubject(context.displaySurface, context.mode);
  return {
    title: `${resolved} - ${formatFriendlyDate(context.now ?? new Date())}`,
    titleSource: "context",
    sourceAppName: cleanApp,
    sourceWindowTitle: cleanWindow,
  };
}
