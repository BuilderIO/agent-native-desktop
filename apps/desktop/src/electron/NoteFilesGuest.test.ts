import * as NodeVM from "node:vm";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import { noteFilesScript } from "./NoteFilesGuest.ts";

const origin = "t3code://desktop.invalid";
const root = "browser:/NoteCraft/";
type Files = {
  onOpen?: (callback: (file: { name: string; path: string }) => void) => void;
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

type FakeElement = EventTarget & {
  tagName: string;
  type: string;
  disabled: boolean;
  tabIndex: number;
  textContent: string;
  style: { cssText?: string };
  children: FakeElement[];
  attributes: Map<string, string>;
  setAttribute: (name: string, value: string) => void;
  append: (...nodes: FakeElement[]) => void;
  remove: () => void;
  focus: () => void;
};

// The few IndexedDB calls the guest makes, over a map that outlives the page.
function database(
  disk: Map<string, Uint8Array>,
  full: () => boolean,
  hang: () => boolean = () => false,
) {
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
        if (hang()) return;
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

function open(
  disk = new Map<string, Uint8Array>(),
  full = () => false,
  hang = () => false,
  storage = new Map<string, string>(),
) {
  const sent: { dirty?: boolean }[] = [];
  const keys: Record<string, unknown>[] = [];
  const opened: { name: string; path: string }[] = [];
  const parent = { postMessage: (message: object) => void sent.push(message) };
  const localStorage = {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => void storage.set(key, value),
    removeItem: (key: string) => void storage.delete(key),
  };
  const window = Object.assign(new EventTarget(), {
    parent,
    setTimeout,
    clearTimeout,
    console: { error: () => undefined },
    location: { reload: vi.fn() },
    localStorage,
  });
  const listen = vi.spyOn(window, "addEventListener");
  const bodyChildren: FakeElement[] = [];
  const body = {
    children: bodyChildren,
    append: vi.fn((...nodes: FakeElement[]) => {
      bodyChildren.push(...nodes);
    }),
    dispatchEvent: (key: Record<string, unknown>) => keys.push(key),
  };
  const edge = new EventTarget();
  const documentState: {
    body: typeof body;
    documentElement: EventTarget;
    activeElement: FakeElement | null;
    createElement: (tag: string) => FakeElement;
  } = {
    body,
    documentElement: edge,
    activeElement: null,
    createElement: (tag: string) => {
      const upper = tag.toUpperCase();
      let ownText = "";
      const children: FakeElement[] = [];
      const attributes = new Map<string, string>();
      const node: FakeElement = Object.assign(new EventTarget(), {
        tagName: upper,
        type: upper === "BUTTON" ? "submit" : "",
        disabled: false,
        tabIndex: upper === "BUTTON" ? 0 : -1,
        style: {},
        children,
        attributes,
        setAttribute: (name: string, value: string) => void attributes.set(name, value),
        append: (...nodes: FakeElement[]) => {
          children.push(...nodes);
        },
        remove: () => {
          const index = bodyChildren.indexOf(node);
          if (index !== -1) bodyChildren.splice(index, 1);
        },
        focus: () => {
          if (!node.disabled) documentState.activeElement = node;
        },
        textContent: "",
      });
      Object.defineProperty(node, "textContent", {
        enumerable: true,
        get() {
          return ownText + children.map((child) => child.textContent).join("");
        },
        set(value: string) {
          if (documentState.activeElement && children.includes(documentState.activeElement)) {
            documentState.activeElement = null;
          }
          children.length = 0;
          ownText = value;
        },
      });
      return node;
    },
  };
  const page: Record<string, unknown> = {
    window,
    indexedDB: database(disk, full, hang),
    IDBKeyRange: { bound: (from: string, to: string) => ({ from, to }) },
    document: documentState,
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
  notes.onOpen?.((file) => void opened.push(file));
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
  const crash = () =>
    window.dispatchEvent(event("error", { error: new WebAssembly.RuntimeError("unreachable") }));
  const reopenButton = () => {
    const notice = bodyChildren.at(-1);
    return notice?.children.find((child) => child.tagName === "BUTTON");
  };
  return {
    notes,
    write,
    text,
    list,
    dirty,
    keys,
    opened,
    storage,
    body,
    document: documentState,
    disk,
    edge,
    window,
    click,
    crash,
    reopenButton,
  };
}

function start(disk?: Map<string, Uint8Array>, storage?: Map<string, string>) {
  const app = open(disk, undefined, undefined, storage);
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
  expect(await second.list()).toEqual([
    root + ".notecraft/settings.toml",
    root + "trip/plan/index.html",
  ]);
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

  const second = start(first.disk, first.storage);
  expect(await second.list()).toEqual(
    [
      ".notecraft/settings.toml",
      "welcome-notes/_node.toml",
      "welcome-notes/00-start/_node.toml",
      "welcome-notes/00-start/welcome/assets/banner.png",
      "welcome-notes/00-start/welcome/index.html",
    ]
      .map((path) => root + path)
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
    [
      ".notecraft/settings.toml",
      "trip/plan-2/index.html",
      "welcome-notes/00-start/_node.toml",
      "welcome-notes/_node.toml",
    ].map((path) => root + path),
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
  const { window, body, crash, reopenButton } = open();
  window.dispatchEvent(event("error", { error: new Error("a picture did not load") }));
  expect(body.append).not.toHaveBeenCalled();
  for (let times = 0; times < 2; times++) crash();
  expect(body.append).toHaveBeenCalledOnce();
  reopenButton()!.dispatchEvent(new Event("click"));
  expect(window.location.reload).toHaveBeenCalledOnce();
});

it("says when NoteCraft stops before the last words are saved", () => {
  const { notes, body, crash } = open();
  notes.setUnsaved(true);
  crash();
  expect(body.children).toHaveLength(1);
  expect(body.children[0]!.textContent).toContain("your last words weren't saved");
});

it("waits for a running write before reopening and ignores a double click", async () => {
  const { write, window, disk, crash, reopenButton } = open();
  write("notes/page.toml", "last words");
  crash();
  const button = reopenButton()!;
  button.dispatchEvent(new Event("click"));
  button.dispatchEvent(new Event("click"));
  expect(window.location.reload).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1);
  expect(window.location.reload).toHaveBeenCalledOnce();
  expect(new TextDecoder().decode(disk.get(root + "notes/page.toml"))).toBe("last words");
});

it("stays open with a reachable Reopen button when a running write fails and needs a deliberate press", async () => {
  const { write, window, body, document, crash, reopenButton } = open(new Map(), () => true);
  write("notes/page.toml", "last words");
  crash();
  const button = reopenButton()!;
  button.focus();
  button.dispatchEvent(new Event("click"));
  expect(window.location.reload).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1);
  expect(window.location.reload).not.toHaveBeenCalled();
  expect(body.children).toHaveLength(1);
  expect(body.children[0]!.textContent).toContain("your last words weren't saved");
  expect(body.children[0]!.children).toContain(button);
  expect(button.type).toBe("button");
  expect(button.disabled).toBe(false);
  expect(button.tabIndex).toBe(0);
  expect(document.activeElement).toBe(button);
  // A second click of a double-click right after the failure warning must not reload yet.
  button.dispatchEvent(new Event("click"));
  expect(window.location.reload).not.toHaveBeenCalled();
  // A held Enter key (repeat) must be ignored even after the cooldown elapses.
  await vi.advanceTimersByTimeAsync(1_000);
  const repeatedEnter = Object.assign(new Event("keydown", { cancelable: true }), {
    key: "Enter",
    repeat: true,
  });
  button.dispatchEvent(repeatedEnter);
  expect(repeatedEnter.defaultPrevented).toBe(true);
  button.dispatchEvent(new Event("click"));
  expect(window.location.reload).not.toHaveBeenCalled();
  // Lifting Enter and making a new deliberate press reopens NoteCraft.
  button.dispatchEvent(Object.assign(new Event("keyup"), { key: "Enter" }));
  const deliberateEnter = Object.assign(new Event("keydown", { cancelable: true }), {
    key: "Enter",
    repeat: false,
  });
  button.dispatchEvent(deliberateEnter);
  expect(deliberateEnter.defaultPrevented).toBe(false);
  button.dispatchEvent(new Event("click"));
  expect(window.location.reload).toHaveBeenCalledOnce();
});

it("clears the unsaved failure warning once a newer write of the same page is stored", async () => {
  let full = true;
  const { write, dirty, body, crash } = open(new Map(), () => full);
  write("notes/page-a.toml", "v1");
  await vi.advanceTimersByTimeAsync(1);
  expect(dirty()).toBe(true);
  full = false;
  write("notes/page-a.toml", "v2");
  await vi.advanceTimersByTimeAsync(1);
  expect(dirty()).toBe(false);
  crash();
  expect(body.children).toHaveLength(1);
  expect(body.children[0]!.textContent).not.toContain("your last words weren't saved");
  expect(body.children[0]!.textContent).toContain("Anything you type now is lost");

  // Saving a different page must not clear an earlier failure on another page.
  let secondFull = true;
  const second = open(new Map(), () => secondFull);
  second.write("notes/page-a.toml", "v1");
  await vi.advanceTimersByTimeAsync(1);
  secondFull = false;
  second.write("notes/page-b.toml", "other");
  await vi.advanceTimersByTimeAsync(1);
  second.crash();
  expect(second.body.children[0]!.textContent).toContain("your last words weren't saved");
});

it.each([
  ["failure before a crash", true],
  ["failure after a crash", false],
])("keeps one notice with a reachable Reopen button on %s", async (_, failFirst) => {
  const { write, window, body, crash, reopenButton } = open(new Map(), () => true);
  write("notes/page.toml", "last words");
  if (failFirst) {
    await vi.advanceTimersByTimeAsync(1);
    crash();
  } else {
    crash();
    await vi.advanceTimersByTimeAsync(1);
  }
  expect(body.children).toHaveLength(1);
  expect(body.children[0]!.textContent).toContain("your last words weren't saved");
  const button = reopenButton()!;
  expect(button.type).toBe("button");
  expect(button.disabled).toBe(false);
  expect(button.tabIndex).toBe(0);
  if (!failFirst) await vi.advanceTimersByTimeAsync(1_000);
  button.dispatchEvent(new Event("click"));
  expect(window.location.reload).toHaveBeenCalledOnce();
});

it("lets someone reopen anyway if a running write never finishes", async () => {
  const { write, window, body, document, crash, reopenButton } = open(
    new Map(),
    () => false,
    () => true,
  );
  write("notes/page.toml", "last words");
  crash();
  const button = reopenButton()!;
  button.focus();
  button.dispatchEvent(new Event("click"));
  await vi.advanceTimersByTimeAsync(1_000);
  button.dispatchEvent(new Event("click"));
  expect(window.location.reload).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(4_000);
  expect(window.location.reload).not.toHaveBeenCalled();
  expect(body.children).toHaveLength(1);
  expect(body.children[0]!.textContent).toContain("your last words may not be saved");
  expect(body.children[0]!.children).toContain(button);
  expect(button.disabled).toBe(false);
  expect(document.activeElement).toBe(button);
  await vi.advanceTimersByTimeAsync(1_000);
  button.dispatchEvent(new Event("click"));
  expect(window.location.reload).toHaveBeenCalledOnce();
});

it("opens Welcome notes at the last edited page after a restart", async () => {
  const first = start();
  await vi.runAllTimersAsync();
  first.write("welcome-to-notecraft/00-start/welcome/index.html", "mine");
  first.write(".notecraft/settings.toml", 'privacy_welcome_seen = "true"\n');
  await vi.runAllTimersAsync();

  const second = start(first.disk, first.storage);
  await second.list();
  expect(second.opened).toEqual([
    { name: "", path: root + "welcome-notes/00-start/welcome/index.html" },
  ]);
  await vi.runAllTimersAsync();
  second.write("welcome-to-notecraft/00-start/welcome/index.html", "second copy");
  await vi.runAllTimersAsync();

  const third = start(first.disk, first.storage);
  await third.list();
  expect(third.opened).toEqual([
    { name: "", path: root + "welcome-notes/00-start/welcome-2/index.html" },
  ]);
});

it("does not change what opens on restart after editing another notebook or deleting the page", async () => {
  const first = start();
  await vi.runAllTimersAsync();
  first.write("welcome-to-notecraft/00-start/welcome/index.html", "mine");
  first.write("trip/plan/index.html", "pack");
  await vi.runAllTimersAsync();

  const second = start(first.disk, first.storage);
  await second.list();
  expect(second.opened).toEqual([]);

  await vi.runAllTimersAsync();
  second.write("welcome-to-notecraft/00-start/welcome/index.html", "again");
  await vi.runAllTimersAsync();
  second.notes.remove(root + "welcome-to-notecraft/00-start/welcome");
  await vi.runAllTimersAsync();

  const third = start(first.disk, first.storage);
  await third.list();
  expect(third.opened).toEqual([]);
});

it("does not reopen Welcome notes if the person last viewed another notebook without editing", async () => {
  const first = start();
  await vi.runAllTimersAsync();
  first.write("welcome-to-notecraft/00-start/welcome/index.html", "mine");
  await vi.runAllTimersAsync();
  first.write(".notecraft/settings.toml", 'last_page = "trip/plan"\n');
  await vi.runAllTimersAsync();

  const second = start(first.disk, first.storage);
  await second.list();
  expect(second.opened).toEqual([]);
});

it("defaults new pages to the built-in interface font at the top level while respecting quoted keys", async () => {
  const fresh = open();
  expect(await fresh.list()).toEqual([root + ".notecraft/settings.toml"]);
  expect(await fresh.text(".notecraft/settings.toml")).toBe('new_page_body_font = "interface"\n');

  fresh.write(".notecraft/settings.toml", 'privacy_welcome_seen = "true"\n');
  await vi.runAllTimersAsync();
  const upgraded = open(fresh.disk);
  expect(await upgraded.text(".notecraft/settings.toml")).toBe(
    'privacy_welcome_seen = "true"\nnew_page_body_font = "interface"\n',
  );

  // Quoted key must be recognized so a second entry is never added.
  upgraded.write(
    ".notecraft/settings.toml",
    '"new_page_body_font" = "noto-sans"\nprivacy_welcome_seen = "true"\n',
  );
  await vi.runAllTimersAsync();
  expect(await open(fresh.disk).text(".notecraft/settings.toml")).toBe(
    '"new_page_body_font" = "noto-sans"\nprivacy_welcome_seen = "true"\n',
  );

  // When sections exist, the default must be inserted at the top level, before any [section].
  upgraded.write(
    ".notecraft/settings.toml",
    'privacy_welcome_seen = "true"\n[window]\nnew_page_body_font = "noto-sans"\nwidth = 800\n',
  );
  await vi.runAllTimersAsync();
  expect(await open(fresh.disk).text(".notecraft/settings.toml")).toBe(
    'privacy_welcome_seen = "true"\nnew_page_body_font = "interface"\n[window]\nnew_page_body_font = "noto-sans"\nwidth = 800\n',
  );
});
