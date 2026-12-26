import { nativeApps } from "../upstream/packages/mods/src/native-apps.ts";
import { sourcePackages } from "../upstream/packages/mods/desktop/sourcePackages.ts";

export * from "../upstream/packages/mods/desktop/sourcePackages.ts";

const nativeAppIds = new Set(nativeApps.map((app) => app.id));

// The CLI can build standalone repositories that have no Desktop installer.
// Source mods for native apps are built on the person's own computer with `npx an-mod`;
// Desktop can't install them. Preset and other mods for those apps still ship.
// Bundled but not offered yet: Explode layers needs its keyboard flow verified, and Smooth brush
// ends lines short of the pointer.
const withheld = new Set<string>(["figcraft-explode-layers", "photocraft-smooth-brush"]);
export const desktopSourcePackages = Object.values(sourcePackages).filter(
  ({ manifest }) =>
    !(manifest.kind === "source" && nativeAppIds.has(manifest.app)) &&
    !withheld.has(manifest.id),
);
