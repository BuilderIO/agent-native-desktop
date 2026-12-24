import * as NodeVM from "node:vm";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import { noteFilesScript } from "./NoteFilesGuest.ts";

const origin = "t3code://desktop.invalid";
const root = "browser:/NoteCraft/";
type Files = {
  files: (prefix: string) => Promise<string[]>;
  read: (path: string) => Promise<Uint8Array>;
  write: (path: string, bytes: Uint8Array) => void;
  remove: (path: string) => void;
  setUnsaved: (value: boolean) => void;
};

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

const event = (type: string, fields: object) => Object.assign(new Event(type), fields);
const later = (work: () => void) => void Promise.resolve().then(work);

// The few IndexedDB calls the guest makes, over a map that outlives the page.
function database(disk: Map<string, Uint8Array>, full: () => boolean) {
  const answer = (result: unknown) => {
    const request = Object.assign(new EventTarget(), { result });
    later(() => request.dispatchEvent(new Event("success")));
    return request;
  };
  const transaction = () => {
    const done = Object.assign(new EventTarget(), { error: new Error("full") });
    const work: (() => void)[] = [];
    later(() =>
      later(() => {
        if (full()) return void done.dispatchEvent(new Event("abort"));
        for (const change of work) change();
        done.dispatchEvent(new Event("complete"));
      }),
    );
    return Object.assign(done, {
      objectStore: () => ({
        getAllKeys: () => answer([...disk.keys()]),
        get: (path: string) => answer(disk.get(path)),
        put: (bytes: Uint8Array, path: string) => work.push(() => disk.set(path, bytes)),
        delete: (at: string | { from: string; to: string }) =>
          work.push(() => {
            for (const path of disk.keys())
              if (typeof at === "string" ? path === at : path >= at.from && path < at.to)
                disk.delete(path);
          }),
      }),
    });
  };
  return { open: () => answer({ transaction }) };
}

function open(disk = new Map<string, Uint8Array>(), full = () => false) {
  const sent: { dirty?: boolean }[] = [];
  const keys: Record<string, unknown>[] = [];
  const parent = { postMessage: (message: object) => void sent.push(message) };
  const window = Object.assign(new EventTarget(), {
    parent,
    setTimeout,
    clearTimeout,
    console: { error: () => undefined },
    location: { reload: vi.fn() },
  });
  const listen = vi.spyOn(window, "addEventListener");
  const element = () =>
    Object.assign(new EventTarget(), { style: {}, setAttribute: () => undefined, append: vi.fn() });
  const body = { append: vi.fn(), dispatchEvent: (key: Record<string, unknown>) => keys.push(key) };
  const edge = new EventTarget();
  const page: Record<string, unknown> = {
    window,
    indexedDB: database(disk, full),
    IDBKeyRange: { bound: (from: string, to: string) => ({ from, to }) },
    document: {
      body,
      documentElement: edge,
      activeElement: null,
      createElement: element,
    },
    navigator: { platform: "MacIntel" },
    KeyboardEvent: function (type: string, fields: object) {
      return { type, ...fields };
    },
    TextDecoder,
    TextEncoder,
    WebAssembly,
  };
  NodeVM.runInNewContext(
    noteFilesScript(origin).replace(/^<script>|<\/script>$/g, ""),
    NodeVM.createContext(page),
  );
  const notes = page.playgroundFiles as Files;
  const write = (path: string, text: string) =>
    notes.write(root + path, new TextEncoder().encode(text));
  const text = async (path: string) => new TextDecoder().decode(await notes.read(root + path));
  const list = async () => [...(await notes.files("browser:/NoteCraft"))].toSorted();
  const dirty = () => {
    window.dispatchEvent(
      event("message", {
        source: parent,
        origin,
        data: { channel: "agent-native:dirty", syncId: 1 },
      }),
    );
    return sent.at(-1)?.dirty;
  };
  // Only a real browser can send a trusted event.
  const click = () => {
    for (const [type, listener] of listen.mock.calls)
      if (type === "pointerdown") (listener as (event: object) => void)({ isTrusted: true });
  };
  return { notes, write, text, list, dirty, keys, body, disk, edge, window, click };
}

function start(disk?: Map<string, Uint8Array>) {
  const app = open(disk);
  app.write("welcome-to-notecraft/_node.toml", 'title = "Welcome to NoteCraft"\n');
  app.write("welcome-to-notecraft/00-start/_node.toml", 'title = "Start here"\n');
  app.write("welcome-to-notecraft/00-start/welcome/index.html", "stock");
  app.write("welcome-to-notecraft/00-start/welcome/assets/banner.png", "picture");
  return app;
}

it("keeps notebooks across a restart and reports work still being saved", async () => {
  const first = open();
  first.write("trip/plan/index.html", "pack");
  expect(first.dirty()).toBe(true);
  await vi.runAllTimersAsync();
  expect(first.dirty()).toBe(false);

  const second = open(first.disk);
  expect(await second.list()).toEqual([root + "trip/plan/index.html"]);
  expect(await second.text("trip/plan/index.html")).toBe("pack");
  second.notes.remove(root + "trip/plan/index.html");
  await vi.runAllTimersAsync();
  expect(first.disk.size).toBe(0);
});

it("keeps what someone writes in the Welcome notebook in a notebook the next start leaves alone", async () => {
  const first = start();
  await vi.runAllTimersAsync();
  expect(first.disk.size).toBe(0);
  first.write("welcome-to-notecraft/00-start/welcome/index.html", "mine");
  await vi.runAllTimersAsync();

  const second = start(first.disk);
  expect(await second.list()).toEqual(
    [
      "_node.toml",
      "00-start/_node.toml",
      "00-start/welcome/assets/banner.png",
      "00-start/welcome/index.html",
    ]
      .map((path) => root + "welcome-notes/" + path)
      .toSorted(),
  );
  expect(await second.text("welcome-notes/_node.toml")).toBe('title = "Welcome notes"\n');
  await vi.runAllTimersAsync();
  second.write("welcome-to-notecraft/00-start/welcome/index.html", "again");
  await vi.runAllTimersAsync();
  // A later start never overwrites the earlier copy.
  expect(await second.text("welcome-notes/00-start/welcome/index.html")).toBe("mine");
  expect(await second.text("welcome-notes/00-start/welcome-2/index.html")).toBe("again");
});

it("forgets a deleted page or section with everything in it", async () => {
  const app = start();
  await vi.runAllTimersAsync();
  app.write("trip/plan/index.html", "pack");
  app.write("trip/plan/assets/map.png", "map");
  app.write("trip/plan-2/index.html", "keep");
  app.write("welcome-to-notecraft/00-start/welcome/index.html", "mine");
  await vi.runAllTimersAsync();
  app.notes.remove(root + "trip/plan");
  app.notes.remove(root + "welcome-to-notecraft/00-start/welcome");
  await vi.runAllTimersAsync();
  expect(await open(app.disk).list()).toEqual(
    ["trip/plan-2/index.html", "welcome-notes/00-start/_node.toml", "welcome-notes/_node.toml"].map(
      (path) => root + path,
    ),
  );
});

it("saves at once when the pointer leaves for the chat", () => {
  const { notes, keys, edge } = open();
  edge.dispatchEvent(new Event("pointerleave"));
  expect(keys).toEqual([]);
  notes.setUnsaved(true);
  edge.dispatchEvent(new Event("pointerleave"));
  expect(keys).toMatchObject([{ type: "keydown", key: "s" }]);
});

it("presses Save once typing pauses, until the page is saved", async () => {
  const { notes, keys } = open();
  notes.setUnsaved(true);
  await vi.advanceTimersByTimeAsync(500);
  expect(keys).toEqual([]);
  await vi.advanceTimersByTimeAsync(300);
  expect(keys).toMatchObject([
    { type: "keydown", key: "s", keyCode: 83, metaKey: true, ctrlKey: false },
    { type: "keyup", metaKey: false },
  ]);
  notes.setUnsaved(false);
  await vi.advanceTimersByTimeAsync(5000);
  expect(keys).toHaveLength(2);
});

it("says so and stays unsaved when notes can't be stored", async () => {
  const { write, dirty, body } = open(undefined, () => true);
  write("trip/plan/index.html", "pack");
  await vi.runAllTimersAsync();
  expect(body.append).toHaveBeenCalledOnce();
  expect(dirty()).toBe(true);
});

it("saves the words typed just before a click, which can stop NoteCraft", () => {
  const { notes, keys, click } = open();
  click();
  expect(keys).toEqual([]);
  notes.setUnsaved(true);
  click();
  expect(keys).toMatchObject([{ type: "keydown", key: "s" }]);
});

it("says once that NoteCraft stopped and offers to reopen it", () => {
  const { window, body } = open();
  window.dispatchEvent(event("error", { error: new Error("a picture did not load") }));
  expect(body.append).not.toHaveBeenCalled();
  for (let times = 0; times < 2; times++)
    window.dispatchEvent(event("error", { error: new WebAssembly.RuntimeError("unreachable") }));
  expect(body.append).toHaveBeenCalledOnce();
  const notice = body.append.mock.calls[0]![0] as { append: ReturnType<typeof vi.fn> };
  (notice.append.mock.calls[0]![0] as EventTarget).dispatchEvent(new Event("click"));
  expect(window.location.reload).toHaveBeenCalledOnce();
});

it("says when NoteCraft stops before the last words are saved", async () => {
  const { notes, window, body } = open();
  notes.setUnsaved(true);
  window.dispatchEvent(event("error", { error: new WebAssembly.RuntimeError("unreachable") }));
  const notice = body.append.mock.calls[0]![0] as { textContent: string };
  expect(notice.textContent).toContain("your last words weren't saved");
});

it.each([
  ["reopens once a running write is stored", false, 1],
  ["stays open when a running write fails", true, 0],
])("%s", async (_, full, reloads) => {
  const { write, window, body } = open(new Map(), () => full);
  write("notes/page.toml", "last words");
  window.dispatchEvent(event("error", { error: new WebAssembly.RuntimeError("unreachable") }));
  const notice = body.append.mock.calls[0]![0] as { append: ReturnType<typeof vi.fn> };
  const button = notice.append.mock.calls[0]![0] as EventTarget;
  button.dispatchEvent(new Event("click"));
  expect(window.location.reload).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1);
  expect(window.location.reload).toHaveBeenCalledTimes(reloads);
});
