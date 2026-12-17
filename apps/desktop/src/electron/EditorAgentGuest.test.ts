// @effect-diagnostics nodeBuiltinImport:off -- Run the serialized guest script.
import * as NodeVM from "node:vm";
import { artcraftCatalog } from "@agent-native/shell/artcraftCatalog";
import { expect, it } from "vite-plus/test";
import { editorAgentScript } from "./EditorAgentGuest.ts";

const origin = "t3code://wordcraft.artcraft.invalid";
const releaseOf = (app: string) => artcraftCatalog.find((item) => item.id === app)!.web!;
const release = releaseOf("wordcraft");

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
  const harness = mount("wordcraft", wordcraft);
  return { blocks, request: harness.request };
}

function mount(app: string, engine: object) {
  const parent = {};
  const win = new EventTarget() as EventTarget & Record<string, unknown>;
  Object.assign(win, { parent, [app]: engine });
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
    new URL("t3code://" + app + ".artcraft.invalid/?control"),
    releaseOf(app),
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
  return { request };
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

it("retitles one slide and leaves the rest of the deck alone", async () => {
  const slides = [
    { index: 1, title: "Northern Lights", other: "Agenda" },
    { index: 2, title: "Budget", other: "Q3" },
  ];
  const undo: string[] = [];
  const match = (text: string) =>
    slides.flatMap((slide) =>
      [slide.title, slide.other].flatMap((value, shape) =>
        value.includes(text)
          ? [{ slide: slide.index, shape, para: 0, start: value.indexOf(text), end: 0 }]
          : [],
      ),
    );
  const deck = mount("deckcraft", {
    docInspect: async () => ({ slides: slides.map(({ index, title }) => ({ index, title })) }),
    request: async () => ({}),
    execute: async (command: string, args: { text?: string; with?: string }) => {
      if (command === "text.find") return match(args.text!);
      if (command === "text.replace") {
        undo.push(JSON.stringify(slides));
        slides[0]!.title = slides[0]!.title.replace(args.text!, args.with!);
        return { replaced: 1 };
      }
      if (command === "edit.undo") slides.splice(0, 2, ...JSON.parse(undo.pop()!));
    },
  });
  const read = await deck.request({ type: "readElements" });
  expect(read.data.elements.map((item: { id: string }) => item.id)).toEqual(["s1", "s2"]);
  const wrong = await deck.request({
    type: "updateElements",
    elements: [{ id: "s2", find: "Northern Lights", text: "x" }],
  });
  expect(wrong.ok).toBe(false);
  const ok = await deck.request({
    type: "updateElements",
    elements: [{ id: "s1", find: "Northern Lights", text: "Chasing the Aurora" }],
  });
  expect(ok.ok).toBe(true);
  expect(slides.map((slide) => slide.title)).toEqual(["Chasing the Aurora", "Budget"]);
});

function sheet(cells: Record<string, string>) {
  let undo: Record<string, string>[] = [];
  return {
    cells,
    ...mount("gridcraft", {
      docInspect: async () => ({
        activeSheet: 0,
        selection: "B3",
        sheets: [{ usedRange: "A1:B3" }],
      }),
      request: async (_: string, args: { cell: string }) => ({ input: cells[args.cell] ?? "" }),
      execute: async (command: string, args: { cell?: string; input?: string }) => {
        if (command === "cell.set") {
          undo.push({ ...cells });
          cells[args.cell!] = args.input!;
        } else if (command === "edit.undo") {
          const previous = undo.pop()!;
          for (const key of Object.keys(cells)) delete cells[key];
          Object.assign(cells, previous);
        }
      },
    }),
  };
}

it("reads the cells and writes a formula into the selected one", async () => {
  const book = sheet({ A1: "Pears", B1: "14", A2: "Limes", B2: "23" });
  const read = await book.request({ type: "readElements" });
  expect(read.data.selection).toBe("B3");
  expect(read.data.elements.find((item: { id: string }) => item.id === "B2").text).toBe("23");
  const ok = await book.request({
    type: "updateElements",
    elements: [{ id: "B3", text: "=SUM(B1:B2)" }],
  });
  expect(ok.ok).toBe(true);
  expect(book.cells.B3).toBe("=SUM(B1:B2)");
});

it("refuses a stale cell or bad address and undoes a partly applied batch", async () => {
  const book = sheet({ A1: "Pears", B1: "14", A2: "Limes", B2: "23" });
  const stale = await book.request({
    type: "updateElements",
    elements: [{ id: "B2", find: "99", text: "1" }],
  });
  expect(stale.ok).toBe(false);
  const partial = await book.request({
    type: "updateElements",
    elements: [
      { id: "B3", text: "5" },
      { id: "nope", text: "6" },
    ],
  });
  expect(partial.ok).toBe(false);
  expect(book.cells).toEqual({ A1: "Pears", B1: "14", A2: "Limes", B2: "23" });
});

it("serves the other Craft apps' scripts only to their own frames", () => {
  const url = (app: string) => new URL("t3code://" + app + ".artcraft.invalid/?control");
  expect(editorAgentScript(url("deckcraft"), releaseOf("deckcraft"), origin)).not.toBe("");
  expect(editorAgentScript(url("gridcraft"), releaseOf("gridcraft"), origin)).not.toBe("");
  expect(editorAgentScript(url("gridcraft"), releaseOf("deckcraft"), origin)).toBe("");
  expect(editorAgentScript(url("photocraft"), releaseOf("photocraft"), origin)).toBe("");
});
