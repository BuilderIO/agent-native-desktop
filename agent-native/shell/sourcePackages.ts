import { T3_APP_ID } from "./appNames.ts";
import { isSourceEditableEditor } from "./editorSources.ts";
import { sourcePackages } from "../upstream/packages/mods/desktop/sourcePackages.ts";

export * from "../upstream/packages/mods/desktop/sourcePackages.ts";

// Only offer source-mod packages whose app Desktop can actually build (plus Desktop itself).
// Standalone CLI-only native apps (such as VS Code, Zed, and Ghostty) are excluded automatically.
export const desktopSourcePackages = Object.values(sourcePackages).filter(
  // Keep Explode layers bundled but out of the Store until its keyboard flow is verified.
  ({ manifest }) =>
    (manifest.app === T3_APP_ID || isSourceEditableEditor(manifest.app)) &&
    manifest.id !== "figcraft-explode-layers",
);
