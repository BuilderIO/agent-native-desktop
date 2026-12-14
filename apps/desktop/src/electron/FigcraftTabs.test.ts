// @effect-diagnostics nodeBuiltinImport:off -- Run the exact injected script without ambient desktop bindings.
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

function editor() {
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
  const parent = {
    postMessage: (message: unknown, target: string) => reply.resolve({ message, target }),
  };
  const uiInspect = vi.fn(async () => ui);
  const script = figcraftTabsScript(url, pin, origin)!;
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
        if (name === "agentNative.download")
          downloadDone = () => cb({ detail: { state: "completed" } });
        if (name === "pointerup") pointerUp = () => cb({});
      },
    },
    document: { getElementById: () => null },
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

it("only retires the app after the last file actually closes", async () => {
  const { check, send, nextReply, docs } = editor();
  await check("sync");
  await check("close", 65);
  await check("close", 42, true);
  docs[0]!.dirty = false;
  const reply = nextReply();
  send("close", 42);
  expect(await reply).toEqual({
    target: origin,
    message: { channel: "figcraft:tabs", closedLastDocument: true },
  });
});
