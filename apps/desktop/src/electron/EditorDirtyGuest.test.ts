import * as NodeVM from "node:vm";
import { artcraftCatalog } from "@agent-native/shell/artcraftCatalog";
import { expect, it } from "vite-plus/test";
import { editorDirtyScript } from "./EditorDirtyGuest.ts";

const origin = "t3code://desktop.invalid";
const channel = "agent-native:dirty";
const releaseOf = (app: string) => artcraftCatalog.find((item) => item.id === app)!.web!;
const scriptFor = (app: string) =>
  editorDirtyScript(new URL("t3code://" + app + ".artcraft.invalid/"), releaseOf(app), origin);

type Stored = { text?: string; at: number };

function mount(
  app: string,
  engine: object,
  stopped = false,
  held = false,
  disk: Record<string, Stored> = {},
) {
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
    performance: { now: () => clock.now, timeOrigin: 1000 },
    navigator: {
      storage: {
        getDirectory: async () => ({
          getDirectoryHandle: async () => ({
            getFileHandle: async (name: string) => {
              const file = disk[name];
              if (!file) throw new Error("not found");
              return {
                getFile: async () => ({ lastModified: file.at, text: async () => file.text }),
              };
            },
          }),
        }),
      },
    },
  });
  const ask = async (
    syncId: unknown,
    from: object = { source: parent, origin },
    name = channel,
  ) => {
    win.dispatchEvent(
      Object.assign(new Event("message"), from, { data: { channel: name, syncId } }),
    );
    for (let index = 0; index < 100; index++) await Promise.resolve();
    return sent;
  };
  return { ask, clock, parent, win };
}

it.each([
  [
    "deckcraft",
    { execute: async (command: string) => command === "file.info" && { dirty: true } },
    true,
  ],
  ["deckcraft", { execute: async () => ({ dirty: false }) }, false],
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
  const { ask } = mount("deckcraft", { execute: async () => ({ dirty: false }) }, false, true);
  expect(await ask(1)).toEqual([{ channel, syncId: 1, dirty: true }]);
});

it.each([
  ["a failed read", { execute: async () => Promise.reject(new Error("busy")) }],
  ["a reply with no dirty flag", { execute: async () => ({}) }],
  ["a list it cannot read", { request: async () => [{ dirty: "yes" }] }],
])("stays silent on %s so the host keeps asking", async (_, engine) => {
  const app = "execute" in engine ? "deckcraft" : "gridcraft";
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

const filmcraft = (dirty: boolean, revision = 7) => ({
  execute: async (command: string) => command === "project.inspect" && { dirty, revision },
});
const effectcraft = (flush = async () => {}, backend = "opfs") => ({
  flush,
  info: () => ({ storage: { backend } }),
});
const stored = { storage: "opfs", dirty: false, flushing: false, saveError: null };
const lightcraft = (stats: object = {}) => ({
  command: async (id: string, params: string) =>
    id === "web.stats" && params === "{}" ? JSON.stringify({ ...stored, ...stats }) : "",
});
const recovery = (revision: number, at = 2000, project = 2001, dirty = true) => ({
  "meta.json": { text: JSON.stringify({ dirty, revision }), at },
  "snapshot.fcproj": { at: project },
});

it.each([
  ["filmcraft", filmcraft(false)],
  ["effectcraft", effectcraft()],
  ["lightcraft", lightcraft()],
])("reports a cancelled save in %s, whose other work is stored", async (app, engine) => {
  expect(await mount(app, engine, false, true).ask(1)).toEqual([
    { channel, syncId: 1, dirty: true },
  ]);
  expect(await mount(app, engine).ask(1)).toEqual([{ channel, syncId: 1, dirty: false }]);
});

it.each([
  ["stored in this session", recovery(7), false],
  ["not written yet", {}, true],
  ["written before the last change", recovery(6), true],
  ["refused by full storage after its details", recovery(7, 2000, 1500), true],
  ["left by an earlier session with the same number", recovery(7, 500, 501), true],
  ["already marked as saved elsewhere", recovery(7, 2000, 2001, false), true],
])("reads a FilmCraft change %s", async (_, disk, dirty) => {
  const { ask } = mount("filmcraft", filmcraft(true), false, false, disk);
  expect(await ask(1)).toEqual([{ channel, syncId: 1, dirty }]);
});

it.each([
  ["effectcraft", "a refused write", effectcraft(async () => Promise.reject(new Error("full")))],
  ["effectcraft", "storage that lasts only for the page", effectcraft(undefined, "memory")],
  ["lightcraft", "a waiting write", lightcraft({ dirty: true })],
  ["lightcraft", "a running write", lightcraft({ flushing: true })],
  ["lightcraft", "a refused write", lightcraft({ saveError: "full" })],
  ["lightcraft", "storage that lasts only for the page", lightcraft({ storage: "memory" })],
])("reports %s as unsaved with %s", async (app, _, engine) => {
  const { ask, clock } = mount(app, engine);
  clock.now = 60_000;
  expect(await ask(1)).toEqual([{ channel, syncId: 1, dirty: true }]);
});

it("stays silent while EffectCraft is still writing", async () => {
  const engine = effectcraft(() => new Promise<void>(() => {}));
  expect(await mount("effectcraft", engine).ask(1)).toEqual([]);
});

it.each([
  ["effectcraft", effectcraft()],
  ["lightcraft", lightcraft()],
])("reports the last change in %s as unsaved until it is handed over", async (app, engine) => {
  const { ask, clock, win } = mount(app, engine);
  const at = async (now: number) => {
    clock.now = now;
    return ((await ask(now)).at(-1) as { dirty: boolean }).dirty;
  };
  win.dispatchEvent(Object.assign(new Event("keydown"), { key: "Meta", metaKey: true }));
  win.dispatchEvent(Object.assign(new Event("keydown"), { key: "q", metaKey: true }));
  expect(await at(1)).toBe(false);
  win.dispatchEvent(new Event("pointerup"));
  expect(await at(1999)).toBe(true);
  expect(await at(2001)).toBe(false);
});

it("answers only its own host on its own channel", async () => {
  const { ask, parent } = mount("deckcraft", { execute: async () => ({ dirty: true }) });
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
