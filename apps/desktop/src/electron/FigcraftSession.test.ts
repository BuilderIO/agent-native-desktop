import * as NodeVM from "node:vm";
import { artcraftCatalog } from "@agent-native/shell/artcraftCatalog";
import { expect, it, vi } from "vite-plus/test";
import { figcraftSessionScript } from "./FigcraftSession.ts";

const pin = artcraftCatalog.find((app) => app.id === "figcraft")!.web!;
const origin = "t3code-dev://app";
const root = "t3code-dev://figcraft.artcraft.invalid/";
const url = new URL(root + "?control");

it("only injects on the FigCraft control entry point", () => {
  for (const href of [
    root,
    root + "?other",
    root + "nested/index.html?control",
    "t3code-dev://photocraft.artcraft.invalid/?control",
  ]) {
    expect(figcraftSessionScript(new URL(href), pin, origin)).toBeUndefined();
  }
  expect(figcraftSessionScript(url, { ...pin, version: "0.21.0" }, origin)).toBeUndefined();
  expect(figcraftSessionScript(url, { ...pin, sha256: "0".repeat(64) }, origin)).toBeUndefined();
  expect(figcraftSessionScript(url, undefined, origin)).toBeTruthy();
  expect(figcraftSessionScript(new URL(root + "index.html?control"), pin, origin)).toBeTruthy();
});

function createMemoryIndexedDb() {
  const stores = new Map<string, Map<string, unknown>>();
  return {
    stores,
    indexedDB: {
      open(_name: string, _version: number) {
        const req: Record<string, unknown> = {};
        queueMicrotask(() => {
          const db = {
            objectStoreNames: { contains: (name: string) => stores.has(name) },
            createObjectStore(name: string) {
              stores.set(name, new Map());
            },
            transaction(name: string) {
              const map = stores.get(name) ?? new Map<string, unknown>();
              stores.set(name, map);
              const tx: Record<string, unknown> = {
                objectStore() {
                  return {
                    get(key: string) {
                      const getReq: Record<string, unknown> = {};
                      queueMicrotask(() => {
                        getReq.result = map.get(key);
                        (getReq.onsuccess as (() => void) | undefined)?.();
                      });
                      return getReq;
                    },
                    put(value: unknown, key: string) {
                      map.set(key, structuredClone(value));
                      queueMicrotask(() => (tx.oncomplete as (() => void) | undefined)?.());
                    },
                    delete(key: string) {
                      map.delete(key);
                      queueMicrotask(() => (tx.oncomplete as (() => void) | undefined)?.());
                    },
                  };
                },
              };
              return tx;
            },
            close() {},
          };
          req.result = db;
          if (!stores.has("session")) (req.onupgradeneeded as (() => void) | undefined)?.();
          (req.onsuccess as (() => void) | undefined)?.();
        });
        return req;
      },
    },
  };
}

type FakeDoc = {
  id: number;
  name: string;
  dirty: boolean;
  active: boolean;
  data: string;
  children: number;
};

function mountGuest(
  idb: ReturnType<typeof createMemoryIndexedDb>,
  initialDocs: FakeDoc[] = [
    { id: 1, name: "Untitled", dirty: false, active: true, data: "", children: 0 },
  ],
) {
  let nextId = Math.max(0, ...initialDocs.map((d) => d.id)) + 1;
  const docs: FakeDoc[] = initialDocs.map((d) => ({ ...d }));
  const listeners = new Map<string, Array<(event: unknown) => void>>();
  const docListeners = new Map<string, Array<(event: unknown) => void>>();
  const posted: Array<{ message: unknown; target: string }> = [];
  const restoredEvents: unknown[] = [];

  const execute = vi.fn(async (cmd: string, params: Record<string, unknown>) => {
    if (cmd === "doc.list") {
      return docs.map((d, index) => ({
        id: d.id,
        index,
        name: d.name,
        dirty: d.dirty,
        active: d.active,
      }));
    }
    if (cmd === "file.saveAs") {
      const active = docs.find((d) => d.active)!;
      return { name: `${active.name}.figcraft`, data: active.data };
    }
    if (cmd === "file.open") {
      const name = String(params.name).replace(/\.figcraft$/, "");
      const data = String(params.data);
      for (const d of docs) d.active = false;
      docs.push({ id: nextId++, name, dirty: false, active: true, data, children: 1 });
      return { index: docs.length - 1 };
    }
    if (cmd === "file.close") {
      const idx = Number(params.index);
      docs.splice(idx, 1);
      if (docs.length > 0 && !docs.some((d) => d.active)) docs[0]!.active = true;
      return {};
    }
    if (cmd === "doc.switch") {
      const idx = Number(params.index);
      docs.forEach((d, i) => {
        d.active = i === idx;
      });
      return {};
    }
    return {};
  });

  const request = vi.fn(async (method: string) => {
    if (method === "document.inspect") {
      const active = docs.find((d) => d.active)!;
      return {
        id: active.id,
        name: active.name,
        dirty: active.dirty,
        kind: "design",
        pages: [{ childCount: active.children, children: active.children ? [{}] : [] }],
        history: { undo: active.dirty ? [{}] : [], redo: 0 },
        styles: [],
        images: 0,
        variables: 0,
      };
    }
    return {};
  });

  const uiInspect = vi.fn(async () => ({
    home: false,
    presenting: false,
    viewOnly: null,
    presentTabs: [],
  }));

  const parent = {
    postMessage: (message: unknown, target: string) => {
      posted.push({ message, target });
    },
  };

  class FakeCustomEvent {
    readonly type: string;
    readonly detail: unknown;
    constructor(type: string, init?: { detail?: unknown }) {
      this.type = type;
      this.detail = init?.detail;
    }
  }

  const dispatchEvent = (event: { type: string }) => {
    if (event.type === "agent-native:figcraft-restored") restoredEvents.push(event);
    for (const cb of listeners.get(event.type) ?? []) cb(event);
    return true;
  };

  const script = figcraftSessionScript(url, pin, origin)!;
  NodeVM.runInNewContext(script.slice("<script>".length, -"</script>".length), {
    CustomEvent: FakeCustomEvent,
    indexedDB: idb.indexedDB,
    window: {
      parent,
      figcraft: { execute, request, uiInspect },
      setTimeout,
      clearTimeout,
      addEventListener: (name: string, cb: (event: unknown) => void) => {
        const list = listeners.get(name) ?? [];
        list.push(cb);
        listeners.set(name, list);
      },
      dispatchEvent,
    },
    document: {
      visibilityState: "visible",
      documentElement: {},
      body: {},
      getElementById: () => null,
      addEventListener: (name: string, cb: (event: unknown) => void) => {
        const list = docListeners.get(name) ?? [];
        list.push(cb);
        docListeners.set(name, list);
      },
    },
    IntersectionObserver: class {
      observe() {}
    },
    MutationObserver: class {
      observe() {}
    },
  });

  async function flushHost(syncId = 1) {
    const before = posted.length;
    for (const cb of listeners.get("message") ?? []) {
      cb({
        origin,
        source: parent,
        data: { channel: "figcraft:session", action: "flush", syncId },
      });
    }
    await vi.waitFor(() => expect(posted.length).toBeGreaterThan(before));
    return posted.at(-1);
  }

  return { docs, execute, posted, restoredEvents, flushHost, dispatchEvent, listeners };
}

it("persists multiple FigCraft designs across reloads and restores active tab", async () => {
  const idb = createMemoryIndexedDb();
  const first = mountGuest(idb, [
    {
      id: 1,
      name: "Landing Hero",
      dirty: true,
      active: true,
      data: "base64-design-1",
      children: 2,
    },
  ]);
  await first.flushHost(1);

  first.docs[0]!.active = false;
  first.docs.push({
    id: 2,
    name: "Pricing Cards",
    dirty: true,
    active: true,
    data: "base64-design-2",
    children: 3,
  });
  const reply = await first.flushHost(2);
  expect(reply).toEqual({
    target: origin,
    message: { channel: "figcraft:session", ok: true, syncId: 2 },
  });

  // Simulate Desktop update / mod switch / restart with a fresh empty FigCraft frame.
  const reloaded = mountGuest(idb);
  await vi.waitFor(() => expect(reloaded.restoredEvents.length).toBe(1));
  expect(reloaded.docs.map((d) => ({ name: d.name, data: d.data, active: d.active }))).toEqual([
    { name: "Landing Hero", data: "base64-design-1", active: false },
    { name: "Pricing Cards", data: "base64-design-2", active: true },
  ]);

  // Closing both designs back to a blank default clears persisted session.
  reloaded.docs.splice(0, reloaded.docs.length, {
    id: 99,
    name: "Untitled",
    dirty: false,
    active: true,
    data: "",
    children: 0,
  });
  await reloaded.flushHost(3);
  expect(idb.stores.get("session")?.get("current")).toBeUndefined();
});

it("does not clobber active user input if touched before restore finishes", async () => {
  const idb = createMemoryIndexedDb();
  idb.stores.set(
    "session",
    new Map([
      [
        "current",
        {
          version: 1,
          activeKey: "doc-1",
          docs: [{ key: "doc-1", name: "Old.figcraft", data: "base64-old", updatedAt: 1 }],
        },
      ],
    ]),
  );

  const guest = mountGuest(idb);
  for (const cb of guest.listeners.get("pointerdown") ?? []) cb({});
  for (let i = 0; i < 6; i += 1) {
    await new Promise<void>((resolve) => queueMicrotask(resolve));
  }
  expect(guest.restoredEvents.length).toBe(0);
  expect(guest.docs).toHaveLength(1);
  expect(guest.docs[0]?.name).toBe("Untitled");
});

const stored = (...names: string[]) => ({
  version: 1,
  activeKey: "doc-0",
  docs: names.map((name, i) => ({
    key: `doc-${i}`,
    name: `${name}.figcraft`,
    data: `data-${name}`,
    updatedAt: 1,
  })),
});
const recoveredTab = (name: string): FakeDoc => ({
  id: 7,
  name,
  dirty: true,
  active: true,
  data: `data-${name}`,
  children: 2,
});
const keptNames = (idb: ReturnType<typeof createMemoryIndexedDb>) =>
  (idb.stores.get("session")?.get("current") as ReturnType<typeof stored> | undefined)?.docs
    .map((doc) => doc.name)
    .sort();

it("opens the other stored designs beside FigCraft's own copy after a crash", async () => {
  const idb = createMemoryIndexedDb();
  idb.stores.set("session", new Map([["current", stored("A", "B")]]));
  const guest = mountGuest(idb, [recoveredTab("B")]);
  await vi.waitFor(() => expect(guest.restoredEvents.length).toBe(1));
  await guest.flushHost();
  expect(guest.docs.map((d) => [d.name, d.active])).toEqual([
    ["B", true],
    ["A", false],
  ]);
  expect(keptNames(idb)).toEqual(["A.figcraft", "B.figcraft"]);
});

it("keeps stored designs that could not be opened yet", async () => {
  const idb = createMemoryIndexedDb();
  idb.stores.set("session", new Map([["current", stored("A")]]));
  const guest = mountGuest(idb);
  // A click while FigCraft loads leaves the stored design closed.
  guest.dispatchEvent({ type: "pointerdown" });
  Object.assign(guest.docs[0]!, { name: "New", dirty: true, data: "data-New", children: 1 });
  await guest.flushHost();
  expect(guest.docs.map((d) => d.name)).toEqual(["New"]);
  expect(keptNames(idb)).toEqual(["A.figcraft", "New.figcraft"]);
});

it("does not reopen a stored design that just stopped FigCraft, but keeps it", async () => {
  const idb = createMemoryIndexedDb();
  idb.stores.set("session", new Map([["current", { ...stored("Bad", "B"), opening: true }]]));
  const guest = mountGuest(idb, [recoveredTab("B")]);
  await guest.flushHost();
  expect(guest.docs.map((d) => d.name)).toEqual(["B"]);
  expect(keptNames(idb)).toEqual(["B.figcraft", "Bad.figcraft"]);
});

it("reads the stored designs again when the first read fails", async () => {
  const idb = createMemoryIndexedDb();
  idb.stores.set("session", new Map([["current", stored("A")]]));
  const open = idb.indexedDB.open;
  let failures = 1;
  idb.indexedDB.open = (name, version) => {
    const req = open(name, version);
    if (failures-- > 0) {
      let fail: (() => void) | undefined;
      return Object.defineProperties({} as typeof req, {
        onerror: {
          set(cb: () => void) {
            fail = cb;
            queueMicrotask(cb);
          },
          get: () => fail,
        },
      });
    }
    return req;
  };
  const guest = mountGuest(idb);
  Object.assign(guest.docs[0]!, { name: "New", dirty: true, data: "data-New", children: 1 });
  await guest.flushHost();
  expect(keptNames(idb)).toEqual(["A.figcraft", "New.figcraft"]);
});
