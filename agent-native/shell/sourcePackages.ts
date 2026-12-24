import { sourcePackages } from "../upstream/packages/mods/desktop/sourcePackages.ts";

export * from "../upstream/packages/mods/desktop/sourcePackages.ts";

// The CLI can build standalone repositories that have no Desktop installer.
export const desktopSourcePackages = Object.values(sourcePackages).filter(
  // Keep Explode layers bundled but out of the Store until its keyboard flow is verified.
  ({ manifest }) => manifest.app !== "vscode" && manifest.id !== "figcraft-explode-layers",
);
