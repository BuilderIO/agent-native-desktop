import { sourcePackages } from "../upstream/packages/mods/desktop/sourcePackages.ts";

export * from "../upstream/packages/mods/desktop/sourcePackages.ts";

// The CLI can build standalone repositories that have no Desktop installer.
export const desktopSourcePackages = Object.values(sourcePackages).filter(
  ({ manifest }) => manifest.app !== "vscode",
);
