import * as NodeVM from "node:vm";
import { artcraftCatalog } from "@agent-native/shell/artcraftCatalog";
import { protectedEditors } from "@agent-native/shell/unsavedEditors";
import { expect, it } from "vite-plus/test";
import { editorDirtyScript } from "./EditorDirtyGuest.ts";

const origin = "t3code://desktop.invalid";
const channel = "agent-native:dirty";
const releaseOf = (app: string) => artcraftCatalog.find((item) => item.id === app)!.web!;
const scriptFor = (app: string) =>
  editorDirtyScript(new URL("t3code://" + app + ".artcraft.invalid/"), releaseOf(app), origin);

type Stored = { text: string; size: number; lastModified: number };

// The app's browser storage, shared by all windows of one editor. Each page has its own file handles.
function storage() {
  const disk = new Map<string, Stored>();
  let time = 0;
  let tick = 1;
  let unreadable = false;
  const held = new Set<object>();
  const turns = new Map<string, Promise<void>>();
  let paused: Promise<void> | undefined;
  const page = () => {
    const window = {};
    let gone = false;
    let full = false;
    let refusals = 0;
    const locks = {
      request: async (name: string, options: object, run = options as () => Promise<void>) => {
        if (run !== options) return void held.add(Object.assign(window, { name }));
        const turn = (turns.get(name) ?? Promise.resolve()).then(() => (gone ? undefined : run()));
        turns.set(
          name,
          turn.catch(() => {}),
        );
        return turn;
      },
      query: async () => ({ held: [...held] }),
    };
    class FileHandle {
      readonly name: string;
      readonly folder: string;
      constructor(name: string, folder: string) {
        this.name = name;
        this.folder = folder;
      }
      async getFile() {
        if (unreadable) throw new Error("cannot be read");
        const file = disk.get(this.folder + this.name)!;
        return { ...file, text: async () => file.text };
      }
      async createWritable() {
        const name = this.folder + this.name;
        let text = "";
        return {
          write: async (data: string) => void (text = data),
          close: async () => {
            if (full) {
              refusals++;
              throw new Error("full");
            }
            const wait = paused;
            paused = undefined;
            disk.set(name, { text, size: text.length, lastModified: (time += tick) });
            await wait;
          },
        };
      }
    }
    const open = (path: string, create = false) => {
      const name = path.slice(path.indexOf("/") + 1);
      const folder = path.slice(0, -name.length);
      // The browser creates an empty file before anything is written to it.
      if (create && !disk.has(path)) disk.set(path, { text: "", size: 0, lastModified: ++time });
      if (!disk.has(path)) throw new Error("not found");
      return new FileHandle(name, folder);
    };
    const write = async (name: string, text: string, full = false) => {
      const stream = await open(name, true).createWritable();
      if (full) return;
      await stream.write(text);
      await stream.close();
    };
    const close = () => {
      gone = true;
      held.delete(window);
    };
    const refuse = () => void (full = true);
    return { FileHandle, open, write, locks, close, refuse, refused: () => refusals };
  };
  return {
    page,
    breakReading: () => void (unreadable = true),
    stopClock: () => void (tick = 0),
    read: (name: string) => disk.get(name)?.text,
    // The next window to store a file stops there until this is called.
    pause: () => {
      let resume = () => {};
      paused = new Promise((done) => (resume = done));
      return resume;
    },
  };
}

function mount(app: string, engine: object, stopped = false, held = false, shared = storage()) {
  const sent: unknown[] = [];
  const parent = { postMessage: (message: unknown) => void sent.push(message) };
  const win = new EventTarget() as EventTarget & Record<string, unknown>;
  Object.assign(win, { parent, [app]: engine });
  const clock = { now: 0 };
  const files = shared.page();
  const own = app === "filmcraft" ? "recovery" : "effectcraft";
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
    FileSystemFileHandle: files.FileHandle,
    navigator: {
      locks: files.locks,
      storage: {
        getDirectory: async () => ({
          // Files outside the editor's own folder keep it in their test path.
          resolve: async (file: { name: string; folder: string }) => [
            file.folder.slice(0, -1) || own,
            file.name,
          ],
          getDirectoryHandle: async () => ({
            getFileHandle: async (name: string) => files.open(name),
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
  const { write, close, refuse, refused } = files;
  return { ask, clock, parent, win, write, close, refuse, refused };
}

const deckcraft = (...states: boolean[]) => ({
  uiInspect: async () => ({ documents: states.map((dirty) => ({ dirty })) }),
  execute: async () => ({ dirty: states.at(-1) }),
});

it.each([
  ["deckcraft", deckcraft(true, false), true],
  ["deckcraft", deckcraft(false, false), false],
  ["deckcraft", deckcraft(true, true), true],
  [
    "gridcraft",
    {
      uiInspect: async () => ({
        documents: [{ dirty: false }, { dirty: true }],
        editor: {},
        dialog: null,
      }),
    },
    true,
  ],
  [
    "gridcraft",
    { uiInspect: async () => ({ documents: [{ dirty: false }], editor: null, dialog: null }) },
    false,
  ],
  [
    "wordcraft",
    { uiInspect: async () => ({ documents: [{ dirty: false }, { dirty: true }] }) },
    true,
  ],
  ["wordcraft", { uiInspect: async () => ({ documents: [{ dirty: false }] }) }, false],
])("reports %s's own dirty state to the host", async (app, engine, dirty) => {
  const { ask } = mount(app, engine);
  expect(await ask(7)).toEqual([{ channel, syncId: 7, dirty }]);
});

it.each([
  ["texturecraft", "a paint dab before its next dirty snapshot"],
  ["cadcraft", "uncommitted MTEXT or TEXTEDIT input"],
  ["designcraft", "a canvas with no authoritative dirty signal"],
  ["materialcraft", "a canvas with no authoritative dirty signal"],
])("keeps %s unknown for %s", (id) => {
  expect(scriptFor(id)).toBe("");
  expect(protectedEditors({ synced: true, frames: [{ id, title: id, unsaved: null }] })).toEqual([
    { title: id, known: false },
  ]);
});

it.each(["texturecraft", "cadcraft", "designcraft", "materialcraft", "soundcraft", "vectorcraft"])(
  "does not trust a %s source edition with the stock archive pin",
  (id) => {
    const url = new URL("t3code://" + id + ".artcraft.invalid/");
    expect(editorDirtyScript(url, releaseOf(id), origin, { id: "edited" })).toBe("");
  },
);

it("honors WordCraft's comment and reply veto even with clean documents on Home", async () => {
  const { ask, win } = mount("wordcraft", {
    uiInspect: async () => ({ documents: [{ dirty: false }] }),
  });
  const veto = (event: Event) => event.preventDefault();
  win.addEventListener("beforeunload", veto);
  expect(await ask(1)).toEqual([{ channel, syncId: 1, dirty: true }]);
  win.removeEventListener("beforeunload", veto);
  expect((await ask(2)).at(-1)).toEqual({ channel, syncId: 2, dirty: false });
});

it.each([
  ["gridcraft", { editor: { text: "draft" }, dialog: null }],
  ["gridcraft", { editor: null, dialog: { name: "macroEditor" } }],
  ["vectorcraft", { scriptRunning: true, background: [], documents: [] }],
  ["vectorcraft", { scriptRunning: false, background: [] }],
])("keeps unfinished %s edits unknown with clean documents (%j)", async (id, state) => {
  const guest = mount(id, { uiInspect: async () => ({ documents: [{ dirty: false }], ...state }) });
  expect(await guest.ask(1)).toEqual([]);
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
  ["a list it cannot read", { uiInspect: async () => ({ documents: [{ dirty: "yes" }] }) }],
])("stays silent on %s so the host keeps asking", async (_, engine) => {
  expect(await mount("deckcraft", engine).ask(1)).toEqual([]);
});

it.each(["mailcraft", "solidcraft", "pdfcraft"])(
  "asks %s whether its page may be left",
  async (app) => {
    const { ask, win } = mount(app, {});
    let unsaved = true;
    win.addEventListener("beforeunload", (event) => unsaved && event.preventDefault());
    expect(await ask(1)).toEqual([{ channel, syncId: 1, dirty: true }]);
    unsaved = false;
    expect((await ask(2)).at(-1)).toEqual({ channel, syncId: 2, dirty: false });
  },
);

const filmcraft = (dirty: boolean, revision = 7) => ({
  execute: async (command: string) => command === "project.inspect" && { dirty, revision },
});
const effectcraft = (dirty: boolean, flush = async () => {}, backend = "opfs") => ({
  execute: async (command: string) => command === "project.summary" && { dirty },
  flush,
  info: () => ({ storage: { backend } }),
});
const stored = { storage: "opfs", dirty: false, flushing: false, saveError: null };
const lightcraft = (stats: object = {}) => ({
  command: async (id: string, params: string) =>
    id === "web.stats" && params === "{}" ? JSON.stringify({ ...stored, ...stats }) : "",
});
it.each([
  ["filmcraft", filmcraft(false)],
  ["effectcraft", effectcraft(false)],
  ["lightcraft", lightcraft()],
])("reports a cancelled save in %s, whose other work is stored", async (app, engine) => {
  expect(await mount(app, engine, false, true).ask(1)).toEqual([
    { channel, syncId: 1, dirty: true },
  ]);
  expect(await mount(app, engine).ask(1)).toEqual([{ channel, syncId: 1, dirty: false }]);
});

type Page = ReturnType<typeof mount>;
const answer = async (page: Page) => ((await page.ask(1)).at(-1) as { dirty?: boolean })?.dirty;
const filmFiles = async (page: Page, revision: number, full = false, dirty = true) => {
  await page.write("meta.json", JSON.stringify({ dirty, revision }));
  await page.write("snapshot.fcproj", "project", full);
};
const effectFiles = async (page: Page, project = "project") => {
  await page.write("config%2Fsession.ecproj", project);
  await page.write("config%2Fsession.json", "{}");
};

it.each<[string, boolean, (page: Page) => Promise<void>]>([
  ["stored", false, (page) => filmFiles(page, 7)],
  ["not written yet", true, async () => {}],
  ["written before the last one", true, (page) => filmFiles(page, 6)],
  ["whose first write was refused", true, (page) => filmFiles(page, 7, true)],
  [
    "whose later write was refused",
    true,
    async (page) => {
      await filmFiles(page, 6);
      await filmFiles(page, 7, true);
    },
  ],
  ["whose details say saved", true, (page) => filmFiles(page, 7, false, false)],
])("reads a FilmCraft change %s", async (_, dirty, save) => {
  const page = mount("filmcraft", filmcraft(true));
  await save(page);
  expect(await answer(page)).toBe(dirty);
});

it("doesn't take FilmCraft files of an earlier session for its own", async () => {
  const shared = storage();
  const earlier = mount("filmcraft", filmcraft(true), false, false, shared);
  await filmFiles(earlier, 7);
  earlier.close();
  expect(await answer(mount("filmcraft", filmcraft(true), false, false, shared))).toBe(true);
});

it("lets FilmCraft finish a write that can't be read back", async () => {
  const shared = storage();
  const page = mount("filmcraft", filmcraft(true), false, false, shared);
  shared.breakReading();
  await filmFiles(page, 7);
  expect(await answer(page)).toBe(true);
});

it("doesn't take an older FilmCraft project written in the same millisecond for the last one", async () => {
  const shared = storage();
  const page = mount("filmcraft", filmcraft(true), false, false, shared);
  shared.stopClock();
  await filmFiles(page, 6);
  await filmFiles(page, 7, true);
  expect(await answer(page)).toBe(true);
  await filmFiles(page, 7);
  expect(await answer(page)).toBe(false);
});

it("keeps FilmCraft's stored change apart from imported files with the same names", async () => {
  const page = mount("filmcraft", filmcraft(true));
  await filmFiles(page, 7);
  await page.write("media/meta.json", "imported");
  await page.write("media/snapshot.fcproj", "imported");
  expect(await answer(page)).toBe(false);
});

const recovering: [string, (dirty: boolean) => object, (page: Page) => Promise<void>][] = [
  ["filmcraft", filmcraft, (page) => filmFiles(page, 7)],
  ["effectcraft", effectcraft, (page) => effectFiles(page)],
];

it.each(recovering)("protects unsaved work while %s has two windows", async (app, engine, save) => {
  const shared = storage();
  const open = (dirty: boolean) => {
    const page = mount(app, engine(dirty), false, false, shared);
    page.clock.now = 60_000;
    return page;
  };
  const first = open(true);
  await save(first);
  expect(await answer(first)).toBe(false);
  // The second one can still replace the files after the first has answered.
  const second = open(true);
  expect(await answer(first)).toBe(true);
  expect(await answer(second)).toBe(true);
  second.close();
  expect(await answer(first)).toBe(false);
  expect(await answer(open(false))).toBe(false);
});

it.each(recovering)("protects %s work that a closed window replaced", async (app, engine, save) => {
  const shared = storage();
  const [first, second] = [0, 1].map(() => mount(app, engine(true), false, false, shared));
  await save(first!);
  await save(second!);
  second!.close();
  expect(await answer(first!)).toBe(true);
  await save(first!);
  expect(await answer(first!)).toBe(false);
});

it("doesn't take a project for its own that a window wrote while this one was paused", async () => {
  const shared = storage();
  const [first, second] = [0, 1].map(() =>
    mount("effectcraft", effectcraft(true), false, false, shared),
  );
  const rest = async () => {
    for (let index = 0; index < 100; index++) await Promise.resolve();
  };
  const resume = shared.pause();
  const saving = effectFiles(first!, "first");
  await rest();
  void second!.write("config%2Fsession.ecproj", "second");
  await rest();
  second!.close();
  resume();
  await saving;
  first!.clock.now = 60_000;
  expect(await answer(first!)).toBe(false);
  expect(shared.read("config%2Fsession.ecproj")).toBe("first");
});

it("protects an EffectCraft project that another window replaced in the same millisecond", async () => {
  const shared = storage();
  const earlier = mount("effectcraft", effectcraft(true), false, false, shared);
  await effectFiles(earlier);
  earlier.close();
  const [first, second] = [0, 1].map(() =>
    mount("effectcraft", effectcraft(true), false, false, shared),
  );
  shared.stopClock();
  await effectFiles(first!, "first");
  await effectFiles(second!, "other");
  second!.close();
  // Only the view changed, so EffectCraft doesn't store its project again.
  await first!.write("config%2Fsession.json", "{}");
  first!.clock.now = 60_000;
  expect(await answer(first!)).toBe(true);
  await effectFiles(first!, "first");
  expect(await answer(first!)).toBe(false);
});

it("passes a refused write on to the editor once", async () => {
  const page = mount("filmcraft", filmcraft(true));
  await filmFiles(page, 7);
  page.refuse();
  let error = "";
  await page.write("snapshot.fcproj", "newer").catch((cause: Error) => (error = cause.message));
  expect(error).toBe("full");
  expect(page.refused()).toBe(1);
  expect(await answer(page)).toBe(true);
});

it("trusts a project EffectCraft only reopened", async () => {
  const shared = storage();
  const earlier = mount("effectcraft", effectcraft(true), false, false, shared);
  await effectFiles(earlier);
  earlier.close();
  const reopened = mount("effectcraft", effectcraft(true), false, false, shared);
  expect(await answer(reopened)).toBe(false);
});

it.each([
  [
    "effectcraft",
    "a refused write",
    effectcraft(true, async () => Promise.reject(new Error("full"))),
  ],
  ["effectcraft", "storage that lasts only for the page", effectcraft(true, undefined, "memory")],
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
  const engine = effectcraft(true, () => new Promise<void>(() => {}));
  expect(await mount("effectcraft", engine).ask(1)).toEqual([]);
});

it.each([
  ["effectcraft", effectcraft(true)],
  ["lightcraft", lightcraft()],
])("reports the last change in %s as unsaved until it is handed over", async (app, engine) => {
  const page = mount(app, engine);
  const { ask, clock, win } = page;
  if (app === "effectcraft") await effectFiles(page);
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
  const { ask, parent } = mount("deckcraft", deckcraft(true));
  expect(await ask(1, { source: {}, origin })).toEqual([]);
  expect(await ask(2, { source: parent, origin: "t3code://evil.invalid" })).toEqual([]);
  expect(await ask(3, { source: parent, origin }, "photocraft:dirty")).toEqual([]);
  expect(await ask("4")).toEqual([]);
});

it("adds nothing to editors that cannot report their state", () => {
  expect(scriptFor("notecraft")).toBe("");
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
