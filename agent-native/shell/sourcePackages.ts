import { nativeApps } from "../upstream/packages/mods/src/native-apps.ts";
import { sourcePackages } from "../upstream/packages/mods/desktop/sourcePackages.ts";

export * from "../upstream/packages/mods/desktop/sourcePackages.ts";

const nativeAppIds = new Set(nativeApps.map((app) => app.id));

// The CLI can build standalone repositories that have no Desktop installer.
// Source mods for native apps are built on the person's own computer with `npx an-mod`;
// Desktop can't install them. Preset and other mods for those apps still ship.
// Keep Explode layers bundled but out of the Store until its keyboard flow is verified.
export const desktopSourcePackages = Object.values(sourcePackages).filter(
  ({ manifest }) =>
    !(manifest.kind === "source" && nativeAppIds.has(manifest.app)) &&
    manifest.id !== "figcraft-explode-layers",
);
