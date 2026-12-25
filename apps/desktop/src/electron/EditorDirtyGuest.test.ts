import * as NodeVM from "node:vm";
import { artcraftCatalog } from "@agent-native/shell/artcraftCatalog";
import { expect, it } from "vite-plus/test";
import { editorDirtyScript } from "./EditorDirtyGuest.ts";

const origin = "t3code://desktop.invalid";
const channel = "agent-native:dirty";
const releaseOf = (app: string) => artcraftCatalog.find((item) => item.id === app)!.web!;
const scriptFor = (app: string) =>
  editorDirtyScript(new URL("t3code://" + app + ".artcraft.invalid/"), releaseOf(app), origin);

function mount(app: string, engine: object, stopped = false, held = false) {
  const sent: unknown[] = [];
  const parent = { postMessage: (message: unknown) => void sent.push(message) };
  const win = new EventTarget() as EventTarget & Record<string, unknown>;
  Object.assign(win, { parent, [app]: engine });
  const clock = { now: 0 };
  const document = {
    getElementById: (id: string) => (stopped && id === "figcraft_stopped" ? {} : null),
    querySelector: (selector: string) =>
      held && selector === "[data-agent-native-not-saved]" ? {} : null,
  };
  NodeVM.runInNewContext(scriptFor(app).replace(/^<script>|<\/script>$/g, ""), {
    window: win,
    document,
    Event,
    performance: { now: () => clock.now },
  });
  const ask = async (
    syncId: unknown,
    from: object = { source: parent, origin },
    name = channel,
  ) => {
    win.dispatchEvent(
      Object.assign(new Event("message"), from, { data: { channel: name, syncId } }),
    );
    for (let index = 0; index < 20; index++) await Promise.resolve();
    return sent;
  };
  return { ask, clock, parent, win };
}

const deckcraft = (...states: boolean[]) => ({
  uiInspect: async () => ({ documents: states.map((dirty) => ({ dirty })) }),
  execute: async () => ({ dirty: states.at(-1) }),
});

it.each([
  ["deckcraft", deckcraft(true, false), true],
  ["deckcraft", deckcraft(false, false), false],
  ["deckcraft", deckcraft(true, true), true],
  ["gridcraft", { request: async () => [{ dirty: false }, { dirty: true }] }, true],
  ["gridcraft", { request: async () => [{ dirty: false }] }, false],
  [
    "wordcraft",
    {
      execute: async (command: string, args: object) =>
        command === "view.switchWindows" &&
        Object.keys(args).length === 0 && {
          documents: [
            { id: "a", dirty: false },
            { id: "b", dirty: true },
          ],
        },
    },
    true,
  ],
  ["wordcraft", { execute: async () => ({ documents: [{ dirty: false }] }) }, false],
])("reports %s's own dirty state to the host", async (app, engine, dirty) => {
  const { ask } = mount(app, engine);
  expect(await ask(7)).toEqual([{ channel, syncId: 7, dirty }]);
});

it("reports a cancelled save the editor counts as saved", async () => {
  const { ask } = mount("deckcraft", deckcraft(false), false, true);
  expect(await ask(1)).toEqual([{ channel, syncId: 1, dirty: true }]);
});

it.each([
  [
    "an older DeckCraft with only a clean front document",
    { execute: async () => ({ dirty: false }) },
  ],
  ["a failed read", { uiInspect: async () => Promise.reject(new Error("busy")) }],
  ["a missing document list", { uiInspect: async () => ({}) }],
  [
    "an unreadable background deck",
    { uiInspect: async () => ({ documents: [{}, { dirty: false }] }) },
  ],
  ["a list it cannot read", { request: async () => [{ dirty: "yes" }] }],
])("stays silent on %s so the host keeps asking", async (_, engine) => {
  const app = "request" in engine ? "gridcraft" : "deckcraft";
  expect(await mount(app, engine).ask(1)).toEqual([]);
});

it.each(["mailcraft", "solidcraft"])("asks %s whether its page may be left", async (app) => {
  const { ask, win } = mount(app, {});
  let unsaved = true;
  win.addEventListener("beforeunload", (event) => unsaved && event.preventDefault());
  expect(await ask(1)).toEqual([{ channel, syncId: 1, dirty: true }]);
  unsaved = false;
  expect((await ask(2)).at(-1)).toEqual({ channel, syncId: 2, dirty: false });
});

it.each(["filmcraft", "effectcraft", "lightcraft"])(
  "reports unsaved work in %s only while a cancelled save is open",
  async (app) => {
    expect(await mount(app, {}, false, true).ask(1)).toEqual([{ channel, syncId: 1, dirty: true }]);
    expect(await mount(app, {}).ask(1)).toEqual([{ channel, syncId: 1, dirty: false }]);
  },
);

it.each([
  ["filmcraft", 6000],
  ["effectcraft", 2000],
  ["lightcraft", 2000],
])("reports the last changes in %s as unsaved until it has stored them", async (app, stored) => {
  const { ask, clock, win } = mount(app, {});
  const at = async (now: number) => {
    clock.now = now;
    return ((await ask(now)).at(-1) as { dirty: boolean }).dirty;
  };
  win.dispatchEvent(Object.assign(new Event("keydown"), { key: "Meta", metaKey: true }));
  win.dispatchEvent(Object.assign(new Event("keydown"), { key: "q", metaKey: true }));
  expect(await at(1)).toBe(false);
  win.dispatchEvent(new Event("pointerup"));
  expect(await at(stored - 1)).toBe(true);
  expect(await at(stored + 1)).toBe(false);
});

it("answers only its own host on its own channel", async () => {
  const { ask, parent } = mount("deckcraft", deckcraft(true));
  expect(await ask(1, { source: {}, origin })).toEqual([]);
  expect(await ask(2, { source: parent, origin: "t3code://evil.invalid" })).toEqual([]);
  expect(await ask(3, { source: parent, origin }, "photocraft:dirty")).toEqual([]);
  expect(await ask("4")).toEqual([]);
});

it("adds nothing to editors that cannot report their state", () => {
  expect(scriptFor("pdfcraft")).toBe("");
});

const editing = { home: false, presenting: false, viewOnly: null, presentTabs: [] };
const figcraft = (tabs: object[], ui: object = editing) => ({
  execute: async (command: string) => command === "doc.list" && tabs,
  uiInspect: async () => ui,
});
const tab = (id: number, dirty: boolean, active = id === 1) => ({ id, name: "F", dirty, active });

it.each([
  ["an edited background file", [tab(1, false), tab(2, true)], true],
  ["only saved files", [tab(1, false), tab(2, false)], false],
])("reports FigCraft's own tabs with %s", async (_, tabs, dirty) => {
  expect(await mount("figcraft", figcraft(tabs)).ask(5)).toEqual([{ channel, syncId: 5, dirty }]);
});

it.each([
  ["its home screen", figcraft([tab(1, false)], { ...editing, home: true })],
  ["a presentation", figcraft([tab(1, false)], { ...editing, presenting: true })],
  ["a view-only file", figcraft([tab(1, false)], { ...editing, viewOnly: {} })],
  ["presented tabs", figcraft([tab(1, false)], { ...editing, presentTabs: [{}] })],
  ["no active file", figcraft([tab(2, false)])],
  ["an unreadable inspector", figcraft([tab(1, false)], {})],
])("leaves FigCraft unknown on %s", async (_, engine) => {
  expect(await mount("figcraft", engine).ask(5)).toEqual([]);
});

it("leaves a stopped FigCraft unknown", async () => {
  expect(await mount("figcraft", figcraft([tab(1, false)]), true).ask(5)).toEqual([]);
});
