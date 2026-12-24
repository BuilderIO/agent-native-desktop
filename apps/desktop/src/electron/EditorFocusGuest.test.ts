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
  const clock = { now: 0, focused: true };
  class Element {
    focus(_options?: object) {
      calls.push("element");
    }
  }
  let report!: (entries: { isIntersecting: boolean; isVisible: boolean }[]) => void;
  const win = {
    parent: {},
    innerWidth: size.w,
    innerHeight: size.h,
    focus: () => calls.push("window"),
  };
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
      document: { documentElement: {}, hasFocus: () => clock.focused },
      performance: { now: () => clock.now },
    },
  );
  return {
    calls,
    clock,
    win,
    element: new Element(),
    report: (...entries: Parameters<typeof report>[0]) => report(entries),
  };
}

it("keeps focus() to itself until the frame has reported itself painted", () => {
  const frame = mount();
  expect(frame.win).toMatchObject({ observerOptions: { trackVisibility: true } });
  frame.win.focus();
  expect(frame.calls).toEqual([]);

  frame.report({ isIntersecting: true, isVisible: true });
  frame.element.focus();
  frame.win.focus();
  expect(frame.calls).toEqual(["element", "window"]);
});

it("focuses an editor that started in front once the first report arrives", () => {
  const frame = mount();
  frame.element.focus();
  frame.clock.now = 500;
  frame.report({ isIntersecting: false, isVisible: false });
  expect(frame.calls).toEqual([]);
  frame.report({ isIntersecting: true, isVisible: true });
  expect(frame.calls).toEqual(["element"]);
  frame.report({ isIntersecting: true, isVisible: true });
  expect(frame.calls).toEqual(["element"]);
});

it("leaves the keyboard with the chat when an editor opens while someone types there", () => {
  const frame = mount();
  frame.clock.focused = false;
  frame.element.focus();
  frame.report({ isIntersecting: true, isVisible: true });
  frame.clock.focused = true;
  frame.report({ isIntersecting: true, isVisible: true });
  expect(frame.calls).toEqual([]);
});

it("does not take focus when a frame that started hidden is shown later", () => {
  const frame = mount();
  frame.element.focus();
  frame.clock.now = 3_001;
  frame.report({ isIntersecting: true, isVisible: true });
  expect(frame.calls).toEqual([]);
});

it.each([
  ["display:none", { isIntersecting: false, isVisible: false }],
  ["visibility:hidden or opacity:0", { isIntersecting: true, isVisible: false }],
])("suppresses focus() while %s and resumes when shown", (_name, hidden) => {
  const frame = mount();
  frame.report({ isIntersecting: true, isVisible: true });
  frame.report(hidden);
  frame.element.focus();
  frame.win.focus();
  expect(frame.calls).toEqual([]);
  frame.clock.now = 10_000;
  frame.report({ isIntersecting: true, isVisible: true });
  frame.element.focus();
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
