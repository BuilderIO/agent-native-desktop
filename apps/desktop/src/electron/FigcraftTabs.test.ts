import * as NodeVM from "node:vm";
import { artcraftCatalog } from "@agent-native/shell/artcraftCatalog";
import { expect, it, vi } from "vite-plus/test";
import { figcraftTabsScript } from "./FigcraftTabs.ts";

const pin = artcraftCatalog.find((app) => app.id === "figcraft")!.web!;
const origin = "t3code-dev://app";
const root = "t3code-dev://figcraft.artcraft.invalid/";
const url = new URL(root + "?control");

it("only modifies the pinned FigCraft entry point in control mode", () => {
  for (const href of [
    root,
    root + "?other",
    root + "nested/index.html?control",
    "t3code-dev://photocraft.artcraft.invalid/?control",
  ]) {
    expect(figcraftTabsScript(new URL(href), pin, origin)).toBeUndefined();
  }
  expect(figcraftTabsScript(url, { ...pin, version: "0.21.0" }, origin)).toBeUndefined();
  expect(figcraftTabsScript(url, { ...pin, sha256: "0".repeat(64) }, origin)).toBeUndefined();
  expect(figcraftTabsScript(new URL(root + "index.html?control"), pin, origin)).toBeTruthy();
});

function editor(edition?: { id: string }) {
  const docs = [
    { id: 42, name: "Untitled", active: false, dirty: true },
    { id: 65, name: "Second", active: true, dirty: false },
  ];
  const ui = { home: false, presenting: false, viewOnly: null, presentTabs: [] };
  const execute = vi.fn(async (cmd: string, params: { index?: number; name?: string }) => {
    if (cmd === "doc.list") return docs.map((doc, index) => ({ ...doc, index, path: "/private" }));
    if (cmd === "file.duplicate") {
      const original = docs.find((doc) => doc.active)!;
      docs.push({ ...original, id: 72, name: original.name + " (Copy)" });
    }
    if (cmd === "file.new") docs.push({ id: 71, name: params.name!, active: true, dirty: false });
    if (cmd === "file.close") {
      if (docs[params.index!]!.dirty) throw new Error("Unsaved changes");
      docs.splice(params.index!, 1);
    } else {
      docs.forEach((doc, i) => {
        doc.active = i === (params.index ?? docs.length - 1);
      });
    }
  });
  const channel = "figcraft:tabs";
  let receive!: (event: object) => void;
  let pointerUp!: () => void;
  let downloadDone!: () => void;
  let setVisible!: (visible: boolean) => void;
  const scheduled = new Set<() => void>();
  let reply = Promise.withResolvers<unknown>();
  const posted: { syncId?: number }[] = [];
  const parent = {
    postMessage: (message: unknown, target: string) => {
      posted.push(message as { syncId?: number });
      reply.resolve({ message, target });
    },
  };
  const uiInspect = vi.fn(async () => ui);
  const canvasFocus = vi.fn();
  let focused = false;
  let activeElement: unknown = null;
  const focusListeners: (() => void)[] = [];
  const script = figcraftTabsScript(url, pin, origin, edition)!;
  NodeVM.runInNewContext(script.slice("<script>".length, -"</script>".length), {
    window: {
      parent,
      figcraft: { execute, uiInspect },
      setTimeout: (fn: () => void) => {
        scheduled.add(fn);
        return fn;
      },
      clearTimeout: (fn: () => void) => scheduled.delete(fn),
      addEventListener: (name: string, cb: typeof receive) => {
        if (name === "message") receive = cb;
        if (name === "focus") focusListeners.push(() => cb({}));
        if (name === "agentNative.download")
          downloadDone = () => cb({ detail: { state: "completed" } });
        if (name === "pointerup") pointerUp = () => cb({});
      },
    },
    document: {
      body: {},
      get activeElement() {
        return activeElement;
      },
      hasFocus: () => focused,
      getElementById: (id: string) => (id === "figcraft_canvas" ? { focus: canvasFocus } : null),
    },
    IntersectionObserver: class {
      constructor(callback: (entries: { isIntersecting: boolean }[]) => void) {
        setVisible = (visible) => callback([{ isIntersecting: visible }]);
      }
      observe() {}
    },
    MutationObserver: class {
      observe() {}
    },
  });
  function send(action: string, id?: number, overrides = {}) {
    receive({ origin, source: parent, data: { channel, action, id }, ...overrides });
  }
  async function check(action: string, id?: number, declined = false, native = false) {
    reply = Promise.withResolvers();
    send(action, id);
    expect(await reply.promise).toEqual({
      target: origin,
      message: { channel, documents: native ? null : docs, declined },
    });
  }
  async function edit() {
    reply = Promise.withResolvers();
    pointerUp();
    pointerUp();
    expect(scheduled.size).toBe(1);
    const [refresh] = scheduled;
    scheduled.clear();
    refresh!();
    expect(await reply.promise).toMatchObject({ message: { documents: docs } });
    expect(scheduled.size).toBe(0);
  }
  function nextReply() {
    reply = Promise.withResolvers();
    return reply.promise;
  }
  return {
    check,
    send,
    execute,
    docs,
    ui,
    uiInspect,
    edit,
    setVisible,
    pointerUp,
    downloadDone,
    scheduled,
    nextReply,
    posted,
    canvasFocus,
    setFocused: (next: boolean) => {
      focused = next;
    },
    setActiveElement: (next: unknown) => {
      activeElement = next;
    },
    focusWindow: () => {
      focused = true;
      for (const listener of focusListeners) listener();
    },
  };
}

it("keeps the document strip while hidden and refreshes it on return without another click", async () => {
  const { check, send, docs, setVisible, pointerUp, scheduled, uiInspect, nextReply } = editor();
  await check("sync");
  pointerUp();
  setVisible(false);
  pointerUp();
  expect(scheduled.size).toBe(0);
  const reply = nextReply();
  docs[1]!.dirty = true;
  setVisible(true);
  expect(await reply).toMatchObject({ message: { documents: docs } });
  expect(uiInspect).toHaveBeenCalledTimes(2);
  send("off");
  setVisible(false);
  setVisible(true);
  expect(scheduled.size).toBe(0);
});

it("reads the saved document from FigCraft even when the save sheet outlasts the last input", async () => {
  const { check, docs, downloadDone, scheduled, nextReply } = editor();
  docs[1]!.dirty = true;
  await check("sync");
  const reply = nextReply();
  downloadDone();
  // The engine applies the snapshot before processing the next doc.list.
  // The active tab has newer edits, while the background tab is now clean.
  docs[0]!.dirty = false;
  expect(scheduled.size).toBe(1);
  const [refresh] = scheduled;
  refresh!();
  expect(await reply).toMatchObject({ message: { documents: docs } });
});

it("coalesces editor input and idles after the changed document has been reported", async () => {
  const { check, docs, uiInspect, edit } = editor();
  await check("sync");
  docs[1]!.dirty = true;
  await edit();
  expect(uiInspect).toHaveBeenCalledTimes(2);
});

it("stays scoped to its parent, resolves ids after reorder and brings declined closes forward", async () => {
  const { check, send, execute, docs } = editor();
  await check("sync");
  send("new", undefined, { origin: "t3code-dev://other" });
  send("new", undefined, { source: {} });
  send("file.open");
  send("close", undefined);
  await check("new");
  expect(docs).toHaveLength(3);
  expect(docs[2]?.name).toBe("Untitled 2");
  docs.reverse();
  await check("close", 42, true);
  expect(execute).toHaveBeenCalledWith("file.close", { index: 2 });
  expect(docs[2]?.active).toBe(true);
  await check("switch", 65);
  expect(docs[1]?.active).toBe(true);
  await check("close", 71);
  expect(docs.map((doc) => doc.id)).toEqual([65, 42]);
  send("off");
  send("close", 65);
  await check("sync");
  expect(docs).toHaveLength(2);
});

it("restores native tabs on home, presentation or failed inspection", async () => {
  const { check, ui, uiInspect } = editor();
  await check("sync");
  ui.home = true;
  await check("sync", undefined, false, true);
  ui.home = false;
  ui.presenting = true;
  await check("sync", undefined, false, true);
  ui.presenting = false;
  uiInspect.mockRejectedValueOnce(new Error("unavailable"));
  await check("sync", undefined, false, true);
  await check("sync");
});

it("duplicates the right-clicked document even when it was in the background", async () => {
  const { check, docs, execute } = editor();
  await check("sync");
  await check("duplicate", 42);
  expect(execute).toHaveBeenCalledWith("file.duplicate", {});
  expect(docs[2]).toMatchObject({ active: true, name: "Untitled (Copy)" });
  expect(docs[0]?.dirty).toBe(true);
});

it("only retires the app after the last file actually closes, and never focuses the canvas unless the host focuses the frame", async () => {
  const { check, send, nextReply, docs, canvasFocus, setFocused, setActiveElement, focusWindow } =
    editor();
  await check("sync");
  canvasFocus.mockClear();
  // Saved close while unfocused (user moved to chat or app is in background) must not steal focus.
  setFocused(false);
  await check("close", 65);
  expect(canvasFocus).not.toHaveBeenCalled();
  // When Desktop fulfills the shared wish and focuses the frame, the canvas takes focus inside it.
  focusWindow();
  expect(canvasFocus).toHaveBeenCalledOnce();
  // When a text field inside FigCraft is already active, tab actions must not move focus to the canvas.
  canvasFocus.mockClear();
  setFocused(true);
  setActiveElement({ tagName: "INPUT" });
  await check("switch", 42);
  expect(canvasFocus).not.toHaveBeenCalled();
  setActiveElement(null);
  // Declined unsaved close while unfocused must not steal focus either.
  setFocused(false);
  canvasFocus.mockClear();
  await check("close", 42, true);
  expect(canvasFocus).not.toHaveBeenCalled();
  focusWindow();
  expect(canvasFocus).toHaveBeenCalledOnce();
  // Closing the last file retires the app without focusing the canvas.
  docs[0]!.dirty = false;
  canvasFocus.mockClear();
  const reply = nextReply();
  send("close", 42);
  expect(await reply).toEqual({
    target: origin,
    message: { channel: "figcraft:tabs", closedLastDocument: true },
  });
  expect(canvasFocus).not.toHaveBeenCalled();
});

function freshEditor() {
  const events = new EventTarget();
  const parent = {};
  const doc = {
    id: 1,
    name: "Untitled",
    dirty: false,
    path: null,
    kind: "design",
    textEdit: null,
    currentPage: 1,
    pages: [{ id: 1, name: "Page 1", type: "PAGE" }],
    history: { undo: [] as string[], redo: 0 },
    selection: [],
    images: 0,
    variables: 0,
    styles: [],
  };
  const ui = {
    home: false,
    presenting: false,
    viewOnly: null,
    presentTabs: [],
    pendingOpens: 0,
    tabs: [{ live: null }],
    comments: { draft: null, editing: null },
  };
  const tabs = [{ id: 1, name: "Untitled", active: true, dirty: false }];
  const api = {
    request: vi.fn(async () => doc),
    execute: vi.fn(async () => tabs),
    uiInspect: vi.fn(async () => ui),
  };
  const script = figcraftTabsScript(url, pin, origin)!;
  NodeVM.runInNewContext(script.slice("<script>".length, -"</script>".length), {
    window: Object.assign(events, { parent, figcraft: api }),
    document: { getElementById: () => null },
    IntersectionObserver: class {
      observe() {}
    },
    MutationObserver: class {
      observe() {}
    },
  });
  function probe(action = "probe-stock") {
    return new Promise<boolean>((resolve) => {
      const event = Object.assign(new Event("message"), {
        source: parent,
        origin,
        data: { channel: "figcraft:tabs", action },
        ports: [{ postMessage: resolve, close: vi.fn() }],
      });
      events.dispatchEvent(event);
    });
  }
  return { doc, tabs, api, ui, probe, events };
}

it("only acknowledges the untouched first document and the requested toolbar", async () => {
  const { tabs, ui, probe, api } = freshEditor();
  expect(await probe()).toBe(true);
  expect(await probe("probe-classic")).toBe(false);
  Object.assign(ui, { classicTools: { on: true } });
  expect(await probe("probe-classic")).toBe(true);
  expect(await probe()).toBe(false);
  tabs.push({ id: 2, active: false, name: "Second", dirty: false });
  expect(await probe("probe-classic")).toBe(false);
  expect(api.execute.mock.calls.every(([cmd]: unknown[]) => cmd === "doc.list")).toBe(true);
});

it("keeps a saved edit with Undo, and an empty page with Redo, in its original guest", async () => {
  const { doc, probe } = freshEditor();
  doc.history.undo.push("Rectangle");
  expect(await probe()).toBe(false);
  doc.history.undo.length = 0;
  doc.history.redo = 1;
  expect(await probe()).toBe(false);
});

it.each(["copy", "paste", "keydown", "pointerdown", "agentNative.download"])(
  "remembers %s even if inspection still looks untouched",
  async (type) => {
    const { events, probe } = freshEditor();
    const pending = probe();
    events.dispatchEvent(new Event(type));
    expect(await pending).toBe(false);
    expect(await probe()).toBe(false);
  },
);

const syncRequest = (syncId: number) => ({
  data: { channel: "figcraft:tabs", action: "sync", syncId },
});

it("shows modified FigCraft tabs without confirming a clean sync", async () => {
  const { check, send, docs, nextReply } = editor({ id: "modified" });
  await check("sync");
  docs[0]!.dirty = false;
  const clean = nextReply();
  send("sync", undefined, syncRequest(7));
  expect(await clean).toEqual({
    target: origin,
    message: { channel: "figcraft:tabs", documents: docs, declined: false },
  });
  docs[0]!.dirty = true;
  const dirty = nextReply();
  send("sync", undefined, syncRequest(8));
  expect(await dirty).toMatchObject({ message: { documents: docs, syncId: 8 } });
});

it("echoes the request id on a sync reply, even when nothing changed", async () => {
  const { check, send, docs, nextReply } = editor();
  await check("sync");
  const reply = nextReply();
  send("sync", undefined, syncRequest(7));
  expect(await reply).toMatchObject({ message: { documents: docs, syncId: 7 } });
  const again = nextReply();
  send("sync", undefined, syncRequest(8));
  expect(await again).toMatchObject({ message: { documents: docs, syncId: 8 } });
});

it("answers a sync only after a read already in flight, so the reply reflects the edit", async () => {
  const { check, send, docs, pointerUp, scheduled, uiInspect, posted, ui } = editor();
  await check("sync");
  posted.length = 0;
  const gate = Promise.withResolvers<typeof ui>();
  uiInspect.mockImplementationOnce(() => gate.promise);
  pointerUp();
  const [refresh] = scheduled;
  scheduled.clear();
  refresh!();
  docs[1]!.dirty = true;
  send("sync", undefined, syncRequest(9));
  expect(posted).toHaveLength(0);
  gate.resolve(ui);
  await vi.waitFor(() => expect(posted.some((message) => message.syncId === 9)).toBe(true));
  expect(posted.map((message) => message.syncId)).toEqual([undefined, 9]);
});
