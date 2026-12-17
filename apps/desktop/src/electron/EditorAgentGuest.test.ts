// @effect-diagnostics nodeBuiltinImport:off -- Run the serialized guest script.
import * as NodeVM from "node:vm";
import { artcraftCatalog } from "@agent-native/shell/artcraftCatalog";
import { expect, it } from "vite-plus/test";
import { editorAgentScript } from "./EditorAgentGuest.ts";

const origin = "t3code://wordcraft.artcraft.invalid";
const release = artcraftCatalog.find((item) => item.id === "wordcraft")!.web!;

function frame(paragraphs: string[]) {
  const blocks = paragraphs.map((text) => ({ text }));
  let selected = "";
  const undo: string[][] = [];
  const text = (at: number) => blocks[at]!.text;
  const wordcraft = {
    docInspect: async () => ({
      blocks: blocks.map((block, index) => ({ index, text: block.text })),
      selection: { text: selected },
    }),
    execute: async (command: string, args: { text?: string; occurrence?: number }) => {
      if (command === "select.text") {
        // Document-wide, 1-based: the same way the real editor counts matches.
        let seen = 0;
        selected = "";
        for (const block of blocks) {
          for (let at = block.text.indexOf(args.text!); at >= 0;) {
            if (++seen === args.occurrence) selected = args.text!;
            at = block.text.indexOf(args.text!, at + 1);
          }
        }
        if (!selected) throw new Error("not found");
      } else if (command === "text.insert") {
        undo.push(blocks.map((block) => block.text));
        const at = blocks.findIndex((block) => block.text.includes(selected));
        blocks[at]!.text = text(at).replace(selected, () => args.text!);
      } else if (command === "edit.undo") {
        const previous = undo.pop()!;
        blocks.forEach((block, index) => (block.text = previous[index]!));
      }
    },
  };
  const parent = {};
  const win = new EventTarget() as EventTarget & Record<string, unknown>;
  Object.assign(win, { parent, wordcraft });
  const doc = Object.assign(new EventTarget(), {
    documentElement: {},
    getElementById: () => null,
  });
  const sent: Record<string, any>[] = [];
  const port = {
    onmessage: undefined as ((event: { data: unknown }) => Promise<void>) | undefined,
    postMessage: (message: Record<string, any>) => void sent.push(message),
    close() {},
  };
  const script = editorAgentScript(
    new URL("t3code://wordcraft.artcraft.invalid/?control"),
    release,
    origin,
  ).replace(/^<script>|<\/script>$/g, "");
  NodeVM.runInNewContext(script, {
    window: win,
    document: doc,
    crypto,
    Date,
    IntersectionObserver: class {
      constructor(callback: (entries: { isIntersecting: boolean }[]) => void) {
        callback([{ isIntersecting: true }]);
      }
      observe() {}
    },
  });
  const event = Object.assign(new Event("message"), {
    source: parent,
    origin,
    data: { channel: "agent-native:editor" },
    ports: [port],
  });
  win.dispatchEvent(event);
  const request = async (data: object) => {
    const target = sent.findLast((message) => message.type === "canvas")!.target;
    const before = sent.length;
    await port.onmessage!({ data: { id: "r", target, expires: Number.MAX_SAFE_INTEGER, ...data } });
    return sent.slice(before).find((message) => message.type === "editResult")!;
  };
  return { blocks, request };
}

it("changes only the named time and leaves the rest of the document untouched", async () => {
  const doc = frame(["Trip plan", "Departure 8:15 AM sharp. Gate B.", "Bring a passport."]);
  const read = await doc.request({ type: "readElements" });
  expect(read.data.elements.map((item: { text: string }) => item.text)).toEqual([
    "Trip plan",
    "Departure 8:15 AM sharp. Gate B.",
    "Bring a passport.",
  ]);
  const result = await doc.request({
    type: "updateElements",
    elements: [{ id: "b1", find: "8:15 AM", text: "9:30 AM" }],
  });
  expect(result.ok).toBe(true);
  expect(doc.blocks.map((block) => block.text)).toEqual([
    "Trip plan",
    "Departure 9:30 AM sharp. Gate B.",
    "Bring a passport.",
  ]);
});

it("refuses an ambiguous or stale edit and changes nothing", async () => {
  const doc = frame(["Out 8:15 AM", "Back 8:15 AM"]);
  const ambiguous = await doc.request({
    type: "updateElements",
    elements: [{ id: "b0", find: "8:15 AM", text: "9:30 AM" }],
  });
  expect(ambiguous.ok).toBe(false);
  const stale = await doc.request({ type: "updateElements", target: "old", elements: [] });
  expect(stale.ok).toBe(false);
  expect(doc.blocks.map((block) => block.text)).toEqual(["Out 8:15 AM", "Back 8:15 AM"]);
});

it("undoes the whole batch when a later change fails", async () => {
  const doc = frame(["Gate B at 8:15 AM", "Lunch at noon"]);
  const result = await doc.request({
    type: "updateElements",
    elements: [
      { id: "b0", find: "8:15 AM", text: "9:30 AM" },
      { id: "b1", find: "dinner", text: "late" },
    ],
  });
  expect(result.ok).toBe(false);
  expect(doc.blocks.map((block) => block.text)).toEqual(["Gate B at 8:15 AM", "Lunch at noon"]);
});

it("serves no script to another page or app", () => {
  const url = (text: string) => new URL(text);
  expect(
    editorAgentScript(url("t3code://figcraft.artcraft.invalid/?control"), release, origin),
  ).toBe("");
  expect(editorAgentScript(url("t3code://wordcraft.artcraft.invalid/"), release, origin)).toBe("");
  expect(
    editorAgentScript(
      url("t3code://wordcraft.artcraft.invalid/?control"),
      { ...release, sha256: "x" },
      origin,
    ),
  ).toBe("");
});
