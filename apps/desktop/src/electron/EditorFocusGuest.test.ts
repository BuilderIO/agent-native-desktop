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

function mount(size = { w: 800, h: 600 }) {
  const calls: string[] = [];
  const keyboard = { here: true };
  class Element {
    focus(_options?: object) {
      calls.push("element");
    }
  }
  let report!: (entries: { isIntersecting: boolean; isVisible: boolean }[]) => void;
  const win = Object.assign(new EventTarget(), {
    parent: {},
    innerWidth: size.w,
    innerHeight: size.h,
    focus: () => void calls.push("window"),
  });
  class Observer {
    constructor(callback: typeof report, options: object) {
      report = callback;
      Object.assign(win, { observerOptions: options });
    }
    observe() {}
  }
  NodeVM.runInNewContext(
    editorFocusScript(entry("deckcraft"), pin("deckcraft"), origin).slice(8, -9),
    {
      window: win,
      HTMLElement: Element,
      IntersectionObserver: Observer,
      document: { documentElement: {}, hasFocus: () => keyboard.here },
    },
  );
  return {
    calls,
    win,
    giveKeyboard: (here: boolean) => {
      keyboard.here = here;
      win.dispatchEvent(new Event(here ? "focus" : "blur"));
    },
    element: new Element(),
    report: (...entries: Parameters<typeof report>[0]) => report(entries),
  };
}

const shown = { isIntersecting: true, isVisible: true };

it("focuses an editor once, when its frame is first reported painted", () => {
  const frame = mount();
  expect(frame.win).toMatchObject({ observerOptions: { trackVisibility: true } });
  frame.element.focus();
  frame.report({ isIntersecting: false, isVisible: false });
  expect(frame.calls).toEqual([]);
  frame.report(shown);
  expect(frame.calls).toEqual(["element"]);
  frame.report(shown);
  expect(frame.calls).toEqual(["element"]);
  frame.element.focus();
  expect(frame.calls).toEqual(["element", "element"]);
});

it("leaves the keyboard with the chat until the shell or a click gives it to the frame", () => {
  const frame = mount();
  frame.giveKeyboard(false);
  frame.element.focus();
  frame.report(shown);
  frame.element.focus();
  frame.win.focus();
  expect(frame.calls).toEqual([]);
  frame.giveKeyboard(true);
  expect(frame.calls).toEqual(["element"]);
});

it.each([
  ["display:none", { isIntersecting: false, isVisible: false }],
  ["visibility:hidden or opacity:0", { isIntersecting: true, isVisible: false }],
])("holds focus() while %s, even if the hidden frame has the keyboard", (_name, hidden) => {
  const frame = mount();
  frame.report(shown);
  frame.report(hidden);
  frame.element.focus();
  frame.giveKeyboard(true);
  expect(frame.calls).toEqual([]);
  frame.report(shown);
  expect(frame.calls).toEqual(["element"]);
});

it("suppresses focus() in a frame with no size", () => {
  const frame = mount({ w: 0, h: 0 });
  frame.report({ isIntersecting: true, isVisible: true });
  frame.element.focus();
  expect(frame.calls).toEqual([]);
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
