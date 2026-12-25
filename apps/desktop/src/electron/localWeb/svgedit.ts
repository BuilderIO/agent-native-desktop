import type { LocalWebManifest } from "../LocalWebManifest.ts";
import { svgeditMods } from "../../../../../agent-native/upstream/packages/mods/desktop/localWeb/svgeditMods.ts";

const version = "7.5.0";

const release = {
  url: `https://registry.npmjs.org/svgedit/-/svgedit-${version}.tgz`,
  bytes: 9_344_194,
  sha256: "c64021760e3e39461b9e9ae8c3e9ca42e0dadbbe96b4b6a97cf086d33ab3b3d7",
  extract: ["package/dist/editor"],
  entry: "package/dist/editor/index.html",
  entrySha256: "60abee661622050039e5dba8283abd1e9eb7e3921d2c4fd89aa7ae13f29019ef",
} as const;

export const svgedit: LocalWebManifest = {
  id: "svgedit",
  name: "SVG-Edit",
  version,
  repo: "https://github.com/SVG-Edit/svgedit",
  license: "MIT",
  release: {
    arm64: release,
    x64: release,
  },
  staticSite: {
    root: "package/dist/editor",
  },
  run: {
    args: () => [],
    ready: "/index.html",
    startPath: () => "/index.html?forceStorage=true",
  },
  guest: {
    blobUrls: true,
    saveExtensions: ["svg", "pdf"],
    defaultSaveExtension: "svg",
  },
  mods: svgeditMods,
  promptHint:
    "SVG-Edit is a client-side SVG vector editor. Shapes live inside #svgcontent, editor state is on window.svgEditor.svgCanvas, the canvas context menu is #se-cmenu_canvas, and the palette is <se-palette>.",
};
