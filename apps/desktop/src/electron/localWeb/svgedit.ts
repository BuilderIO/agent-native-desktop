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

// SVG-Edit 7.5.0 never clears its unsaved mark after a save, and it compares Cmd+S with a bare "S".
const svgeditSaveScript = String.raw`(() => {
  const isSave = (target) =>
    target instanceof Element && target.closest("#tool_save, #tool_save_as") !== null;
  let savedAt;
  let fileAt;
  let hasFile = false;
  const top = () => {
    const history = window.svgEditor.svgCanvas.undoMgr;
    return history.undoStack[history.undoStackPointer - 1];
  };
  // The file holds the drawing as it was at the click, not when the save window closed.
  document.addEventListener("click", (event) => {
    if (isSave(event.target) && window.svgEditor?.svgCanvas) savedAt = top();
  }, true);
  document.addEventListener("keydown", (event) => {
    if (!(event.metaKey || event.ctrlKey) || event.altKey || event.key.toLowerCase() !== "s") return;
    const button = document.getElementById(event.shiftKey ? "tool_save_as" : "tool_save");
    if (!button) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    if (event.repeat) return;
    document.activeElement?.blur?.();
    button.click();
  }, true);
  // SVG-Edit marks undo, redo, typed text and source edits as nothing to save. Ask the history too.
  window.addEventListener("beforeunload", () => {
    if (hasFile && top() !== fileAt) window.svgEditor.showSaveWarning = true;
  }, true);
  const connect = () => {
    const editor = window.svgEditor;
    const canvas = editor?.svgCanvas;
    if (!canvas?.runExtensions || !canvas.undoMgr) return void setTimeout(connect, 100);
    const run = canvas.runExtensions;
    canvas.runExtensions = (action, ...rest) => {
      if (action === "onOpenedDocument" || action === "onSavedDocument") {
        fileAt = action === "onSavedDocument" ? savedAt : top();
        hasFile = true;
        if (top() === fileAt) editor.showSaveWarning = false;
      }
      return run(action, ...rest);
    };
  };
  connect();
})();`;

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
  pageFix: svgeditSaveScript,
  mods: svgeditMods,
  promptHint:
    "SVG-Edit is a client-side SVG vector editor. Shapes live inside #svgcontent, editor state is on window.svgEditor.svgCanvas, the canvas context menu is #se-cmenu_canvas, and the palette is <se-palette>.",
};
