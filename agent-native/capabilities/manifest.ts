// Capability names and desktop manifest fields ported from labs c11def21e.
export const nativeCapabilities = [
  "capture.screen@1",
  "capture.audio@1",
  "capture.camera@1",
  "speech.transcribe@1",
  "dictation.insert@1",
  "meetings.detect@1",
  "calendar.read@1",
  "screen.memory@1",
  "hotkeys@1",
  "menubar@1",
  "surfaces@1",
  "notifications@1",
  "background@1",
] as const;
export type NativeCapability = (typeof nativeCapabilities)[number];
type Extension = { id: string; version: string };
export interface NativeManifest {
  uses: NativeCapability[];
  menubar?: { id: string; icon: string; popover: string; size: [number, number] };
  hotkeys?: Array<{ id: string; default: string; action: string }>;
  surfaces?: Array<{
    id: string;
    route: string;
    kind: "overlay" | "window";
    excludeFromCapture?: boolean;
    clickThrough?: boolean;
  }>;
  background?: { keepAlive?: boolean; launchAtLogin?: boolean | "ask" };
  extensions?: Extension[];
  chrome?: Extension[];
  mobile?: Extension[];
}

const record = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);
const exact = (v: unknown, keys: string[]): v is Record<string, unknown> =>
  record(v) && Object.keys(v).every((k) => keys.includes(k));
const str = (v: unknown): v is string => typeof v === "string" && v.length > 0;
const route = (v: unknown) => typeof v === "string" && v.startsWith("/");
const optBool = (v: unknown) => v === undefined || typeof v === "boolean";
const extensions = (v: unknown) =>
  Array.isArray(v) && v.every((x) => exact(x, ["id", "version"]) && str(x.id) && str(x.version));

/** Validate untrusted app configuration before it reaches a native registry. */
export function parseNativeManifest(value: unknown): NativeManifest {
  if (
    !exact(value, [
      "uses",
      "menubar",
      "hotkeys",
      "surfaces",
      "background",
      "extensions",
      "chrome",
      "mobile",
    ]) ||
    !Array.isArray(value.uses) ||
    !value.uses.every(
      (x) => typeof x === "string" && (nativeCapabilities as readonly string[]).includes(x),
    )
  )
    throw new Error("Invalid native manifest");
  const { menubar, hotkeys, surfaces, background } = value;
  if (
    menubar !== undefined &&
    !(
      exact(menubar, ["id", "icon", "popover", "size"]) &&
      str(menubar.id) &&
      str(menubar.icon) &&
      route(menubar.popover) &&
      Array.isArray(menubar.size) &&
      menubar.size.length === 2 &&
      menubar.size.every((n) => typeof n === "number" && Number.isFinite(n) && n > 0)
    )
  )
    throw new Error("Invalid native menubar");
  if (
    hotkeys !== undefined &&
    !(
      Array.isArray(hotkeys) &&
      hotkeys.every(
        (x) =>
          exact(x, ["id", "default", "action"]) && str(x.id) && str(x.default) && str(x.action),
      )
    )
  )
    throw new Error("Invalid native hotkeys");
  if (
    surfaces !== undefined &&
    !(
      Array.isArray(surfaces) &&
      surfaces.every(
        (x) =>
          exact(x, ["id", "route", "kind", "excludeFromCapture", "clickThrough"]) &&
          str(x.id) &&
          route(x.route) &&
          (x.kind === "overlay" || x.kind === "window") &&
          optBool(x.excludeFromCapture) &&
          optBool(x.clickThrough),
      )
    )
  )
    throw new Error("Invalid native surfaces");
  if (
    background !== undefined &&
    !(
      exact(background, ["keepAlive", "launchAtLogin"]) &&
      optBool(background.keepAlive) &&
      (optBool(background.launchAtLogin) || background.launchAtLogin === "ask")
    )
  )
    throw new Error("Invalid native background");
  for (const key of ["extensions", "chrome", "mobile"] as const)
    if (value[key] !== undefined && !extensions(value[key]))
      throw new Error(`Invalid native ${key}`);
  return structuredClone(value) as unknown as NativeManifest;
}

/** Reserved declarations are data only; only desktop declarations leave this boundary. */
export function desktopManifest(
  manifest: NativeManifest,
  firstParty: boolean,
): Omit<NativeManifest, "chrome" | "mobile"> {
  if (!firstParty) throw new Error("Native execution requires a first-party app");
  const { chrome: _chrome, mobile: _mobile, ...desktop } = parseNativeManifest(manifest);
  return desktop;
}

/** The caller supplies registry-backed first-party status and an OS/app grant check. */
export async function authorize(
  manifest: NativeManifest,
  firstParty: boolean,
  capability: NativeCapability,
  granted: (capability: NativeCapability) => Promise<boolean>,
): Promise<void> {
  const desktop = desktopManifest(manifest, firstParty);
  if (!desktop.uses.includes(capability) || !(await granted(capability))) {
    throw new Error("Native capability not authorized");
  }
}
