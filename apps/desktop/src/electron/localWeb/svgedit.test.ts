import * as NodeVM from "node:vm";
import { describe, expect, it } from "vite-plus/test";
import { svgedit } from "./svgedit.ts";
import {
  clusterNearShades,
  parseSolidColor,
  shadeDeltaE,
  svgeditMods,
} from "../../../../../agent-native/upstream/packages/mods/desktop/localWeb/svgeditMods.ts";

describe("SVG-Edit mods", () => {
  it("parses explicit solid colors and excludes gradients, none, transparent, and inherit", () => {
    expect(parseSolidColor("#2563eb")?.hex).toBe("#2563eb");
    expect(parseSolidColor("#abc")?.hex).toBe("#aabbcc");
    expect(parseSolidColor("rgb(37, 99, 235)")?.hex).toBe("#2563eb");
    expect(parseSolidColor("red")?.hex).toBe("#ff0000");
    expect(parseSolidColor("url(#grad1)")).toBeNull();
    expect(parseSolidColor("none")).toBeNull();
    expect(parseSolidColor("transparent")).toBeNull();
    expect(parseSolidColor("inherit")).toBeNull();
    expect(parseSolidColor("rgba(37, 99, 235, 0.5)")).toBeNull();
  });

  it("clusters near-identical solid shades while keeping distinct colors separate", () => {
    const counts = new Map([
      ["#2563eb", 4],
      ["#2765ed", 2],
      ["#2360e6", 1],
      ["#ef4444", 3],
    ]);
    const clusters = clusterNearShades(counts);
    expect(clusters).toHaveLength(1);
    expect(clusters[0]!.targetHex).toBe("#2563eb");
    expect(clusters[0]!.totalShapes).toBe(7);
    expect(clusters[0]!.shades.map((s) => s.hex)).toEqual(["#2563eb", "#2765ed", "#2360e6"]);
    expect(shadeDeltaE(parseSolidColor("#2563eb")!, parseSolidColor("#ef4444")!)).toBeGreaterThan(
      50,
    );
  });

  it("exposes both independently toggleable SVG-Edit mods with zero em-dashes", () => {
    expect(svgeditMods.map((m) => m.id)).toEqual(["select-matching-paint", "merge-shades"]);
    for (const mod of svgeditMods) {
      expect(mod.script).toBeTruthy();
      expect(mod.name).not.toContain("\u2014");
      expect(mod.description).not.toContain("\u2014");
    }
  });
});

it("counts a saved SVG as saved until the next change, and saves on Cmd+S", () => {
  const listeners: Record<string, (event: object) => void> = {};
  class Element {
    closest() {
      return this;
    }
    click() {
      clicks += 1;
      listeners.click!({ target: this });
    }
  }
  let clicks = 0;
  const button = new Element();
  const undoMgr = { undoStack: [{}], undoStackPointer: 1 };
  const calls: string[] = [];
  const editor = {
    showSaveWarning: true,
    svgCanvas: { undoMgr, runExtensions: (action: string) => calls.push(action) },
  };
  const change = () => {
    undoMgr.undoStackPointer = undoMgr.undoStack.push({});
    editor.showSaveWarning = true;
  };
  const press = (repeat = false) =>
    listeners.keydown!({
      metaKey: true,
      key: "s",
      repeat,
      preventDefault() {},
      stopImmediatePropagation() {},
    });
  NodeVM.runInNewContext(svgedit.pageFix!, {
    Element,
    window: {
      svgEditor: editor,
      addEventListener: (type: string, listener: (event: object) => void) => {
        listeners[type] = listener;
      },
    },
    document: {
      activeElement: null,
      getElementById: () => button,
      addEventListener: (type: string, listener: (event: object) => void) => {
        listeners[type] = listener;
      },
    },
  });

  press();
  press(true);
  expect(clicks).toBe(1);
  // Cancelled: SVG-Edit reports nothing.
  expect(editor.showSaveWarning).toBe(true);
  press();
  editor.svgCanvas.runExtensions("onSavedDocument");
  expect(editor.showSaveWarning).toBe(false);
  expect(calls).toEqual(["onSavedDocument"]);
  listeners.beforeunload!({});
  expect(editor.showSaveWarning).toBe(false);
  // Typed text and source edits change the drawing without SVG-Edit marking it.
  undoMgr.undoStackPointer -= 1;
  listeners.beforeunload!({});
  expect(editor.showSaveWarning).toBe(true);
  undoMgr.undoStackPointer += 1;
  change();
  expect(editor.showSaveWarning).toBe(true);
  // Changed while the save window was open.
  press();
  change();
  editor.svgCanvas.runExtensions("onSavedDocument");
  expect(editor.showSaveWarning).toBe(true);
});
