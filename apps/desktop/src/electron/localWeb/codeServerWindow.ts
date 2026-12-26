import type * as Electron from "electron";

// Keep the workbench's own theme and title bar. Reserve the leading edge for the
// three macOS window buttons only while those buttons are on top of the editor.
export const codeServerWindow = {
  // VS Code starts shutdown even on a synthetic beforeunload. Check inactive tabs too.
  checkDirty: `(() => {
    const workbench = document.querySelector(".monaco-workbench");
    if (!workbench) return null;
    if (workbench.querySelector(".part.editor .tab.dirty, .open-editors .dirty") || document.title.startsWith("●")) return true;
    if (workbench.querySelector(".editor-instance") && !workbench.querySelector(".part.editor .tab")) return null;
    return false;
  })()`,
  frame: {
    titleBarStyle: "hiddenInset",
    trafficLightPosition: { x: 12, y: 10 },
    minWidth: 480,
    minHeight: 320,
  },
  attach(window: Electron.BrowserWindow, contents: Electron.WebContents) {
    let generation = 0;
    let style: string | undefined;
    function clear() {
      generation++;
      if (style && !contents.isDestroyed()) void contents.removeInsertedCSS(style).catch(() => {});
      style = undefined;
    }
    function update() {
      clear();
      if (contents.isDestroyed() || window.isDestroyed()) return;
      const current = generation;
      const inset = window.isFullScreen() ? 0 : 84;
      const css = `
        .monaco-workbench .part.titlebar > .titlebar-container {
          padding-left: ${inset}px !important;
          -webkit-app-region: drag !important;
        }
        .monaco-workbench .part.titlebar :is(.menubar, .action-item, .command-center,
          .window-controls-container, button, input, a, [role="button"]) {
          -webkit-app-region: no-drag !important;
        }`;
      void contents
        .insertCSS(css, { cssOrigin: "user" })
        .then((key) => {
          if (generation === current) style = key;
          else if (!contents.isDestroyed()) return contents.removeInsertedCSS(key);
        })
        .catch(() => {});
    }
    // Keep the Mac Edit menu and system shortcuts. Other commands belong to the workbench.
    function shortcuts(_event: Electron.Event, input: Electron.Input) {
      if (input.type !== "keyDown") return;
      const system =
        input.meta &&
        !input.shift &&
        !input.alt &&
        (input.control ? input.code === "KeyF" : ["KeyQ", "KeyH", "KeyM"].includes(input.code));
      const edit =
        input.meta &&
        !input.control &&
        !input.alt &&
        (input.shift ? ["KeyZ", "KeyV"] : ["KeyA", "KeyZ", "KeyX", "KeyC", "KeyV"]).includes(
          input.code,
        );
      contents.setIgnoreMenuShortcuts(input.meta && !system && !edit);
    }
    contents.on("before-input-event", shortcuts);
    contents.on("dom-ready", update);
    window.on("enter-full-screen", update);
    window.on("leave-full-screen", update);
    window.once("closed", () => {
      contents.off("dom-ready", update);
      contents.off("before-input-event", shortcuts);
      if (!contents.isDestroyed()) contents.setIgnoreMenuShortcuts(false);
      clear();
    });
    update();
  },
} as const;
