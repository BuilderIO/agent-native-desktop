import * as NodeVM from "node:vm";
import { artcraftCatalog } from "@agent-native/shell/artcraftCatalog";
import { expect, it } from "vite-plus/test";
import { editorFocusScript } from "./EditorFocusGuest.ts";

const origin = "t3code-dev://app";
const pin = (id: string) => artcraftCatalog.find((app) => app.id === id)!.web!;
const entry = (id: string, path = "/") => new URL(`t3code-dev://${id}.artcraft.invalid${path}`);

it("guards the pinned entry page of every catalog web editor", () => {
  for (const app of artcraftCatalog) {
    if (!app.web) continue;
    expect(editorFocusScript(entry(app.id), app.web, origin)).toMatch(/^<script>/);
  }
  expect(editorFocusScript(entry("figcraft", "/?control"), pin("figcraft"), origin)).not.toBe("");
  expect(editorFocusScript(entry("vectorcraft", "/?control"), pin("vectorcraft"), origin)).not.toBe(
    "",
  );
  expect(editorFocusScript(entry("materialcraft"), pin("materialcraft"), origin)).not.toBe("");
  expect(editorFocusScript(entry("unknown-app"), pin("deckcraft"), origin)).toBe("");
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
  const documentElement = new Element("html");
  const page = {
    body,
    documentElement,
    activeElement: body as Element | null,
    hasFocus: () => hasKeyboard,
    querySelector: (selector: string) =>
      selector === "canvas[tabindex]" || selector === "canvas" ? canvas : null,
  };
  const win = Object.assign(new EventTarget(), {
    parent: {},
    focus: () => void calls.push("window"),
  });
  NodeVM.runInNewContext(
    editorFocusScript(entry("figcraft"), pin("figcraft"), origin).slice(8, -9),
    { window: win, HTMLElement: Element, document: page },
  );
  const giveKeyboard = () => {
    hasKeyboard = true;
    win.dispatchEvent(new Event("focus"));
  };
  const blurToBody = () => {
    hasKeyboard = false;
    page.activeElement = body;
  };
  return { calls, win, page, giveKeyboard, blurToBody, input: new Element("input") };
}

it("lets an editor focus itself while its frame has the keyboard", () => {
  const { calls, input, giveKeyboard } = mount(true);
  input.focus();
  // Coming back to the frame leaves the keyboard where the editor put it.
  giveKeyboard();
  expect(calls).toEqual(["input"]);
});

it("blocks unfocused focus() steals (e.g. reload beside chat) and restores canvas on window focus", () => {
  const { calls, win, input, giveKeyboard, blurToBody } = mount(false);
  input.focus();
  win.focus();
  expect(calls).toEqual([]);
  // Shell gives the frame keyboard focus (e.g. Close others or warm sidebar switch).
  giveKeyboard();
  expect(calls).toEqual(["canvas"]);
  // Hiding/blurring back to body and returning focuses the canvas again.
  blurToBody();
  giveKeyboard();
  expect(calls).toEqual(["canvas", "canvas"]);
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
