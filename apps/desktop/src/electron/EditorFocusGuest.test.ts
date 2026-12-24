import * as NodeVM from "node:vm";
import { artcraftCatalog } from "@agent-native/shell/artcraftCatalog";
import { expect, it } from "vite-plus/test";
import { editorFocusScript } from "./EditorFocusGuest.ts";

const origin = "t3code-dev://app";
const pin = (id: string) => artcraftCatalog.find((app) => app.id === id)!.web!;
const entry = (id: string, path = "/") => new URL(`t3code-dev://${id}.artcraft.invalid${path}`);

it("guards only the pinned entry page of DeckCraft, GridCraft and PdfCraft", () => {
  for (const id of ["deckcraft", "gridcraft", "pdfcraft"])
    expect(editorFocusScript(entry(id), pin(id), origin)).toMatch(/^<script>/);
  expect(editorFocusScript(entry("deckcraft", "/?control"), pin("deckcraft"), origin)).not.toBe("");
  expect(editorFocusScript(entry("wordcraft"), pin("wordcraft"), origin)).toBe("");
  expect(editorFocusScript(entry("deckcraft", "/other"), pin("deckcraft"), origin)).toBe("");
  expect(editorFocusScript(entry("deckcraft"), { ...pin("deckcraft"), sha256: "a" }, origin)).toBe(
    "",
  );
  expect(
    editorFocusScript(new URL("https://deckcraft.artcraft.invalid/"), pin("deckcraft"), origin),
  ).toBe("");
});

function mount(hasKeyboard: boolean) {
  const calls: string[] = [];
  class Element {
    readonly name: string;
    constructor(name: string) {
      this.name = name;
    }
    focus() {
      calls.push(this.name);
      page.activeElement = this;
    }
  }
  const canvas = new Element("canvas");
  const body = new Element("body");
  const page = {
    body,
    activeElement: body,
    hasFocus: () => hasKeyboard,
    querySelector: () => canvas,
  };
  const win = Object.assign(new EventTarget(), {
    parent: {},
    focus: () => void calls.push("window"),
  });
  NodeVM.runInNewContext(
    editorFocusScript(entry("deckcraft"), pin("deckcraft"), origin).slice(8, -9),
    { window: win, HTMLElement: Element, document: page },
  );
  const giveKeyboard = () => {
    hasKeyboard = true;
    win.dispatchEvent(new Event("focus"));
  };
  return { calls, win, giveKeyboard, input: new Element("input") };
}

it("lets an editor focus itself while its frame has the keyboard", () => {
  const { calls, input, giveKeyboard } = mount(true);
  input.focus();
  // Coming back to the frame leaves the keyboard where the editor put it.
  giveKeyboard();
  expect(calls).toEqual(["input"]);
});

it("takes no keyboard on its own, and focuses the canvas once the shell or a click gives it", () => {
  const { calls, win, input, giveKeyboard } = mount(false);
  input.focus();
  win.focus();
  expect(calls).toEqual([]);
  giveKeyboard();
  expect(calls).toEqual(["canvas"]);
});

it("does nothing outside a frame", () => {
  const calls: string[] = [];
  class Element {
    focus() {
      calls.push("element");
    }
  }
  const win = { parent: undefined as unknown, focus: () => calls.push("window") };
  win.parent = win;
  NodeVM.runInNewContext(
    editorFocusScript(entry("deckcraft"), pin("deckcraft"), origin).slice(8, -9),
    {
      window: win,
      HTMLElement: Element,
    },
  );
  new Element().focus();
  expect(calls).toEqual(["element"]);
});
