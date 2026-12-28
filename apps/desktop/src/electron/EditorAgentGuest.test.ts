import * as NodeVM from "node:vm";
import { artcraftCatalog } from "@agent-native/shell/artcraftCatalog";
import { expect, it } from "vite-plus/test";
import { editorAgentScript } from "./EditorAgentGuest.ts";

const origin = "t3code://wordcraft.artcraft.invalid";
const releaseOf = (app: string) => artcraftCatalog.find((item) => item.id === app)!.web!;
const release = releaseOf("wordcraft");

function frame(paragraphs: string[], store = (text: string) => text) {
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
        blocks[at]!.text = text(at).replace(selected, () => store(args.text!));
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
  // A test Event is never trusted, so keep the person's input listeners to call directly.
  const people: ((event: { isTrusted: boolean }) => void)[] = [];
  const listen = win.addEventListener.bind(win);
  win.addEventListener = (type: string, listener: never, options?: never) => {
    if (type === "pointerdown" || type === "keydown") people.push(listener);
    else listen(type, listener, options);
  };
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
  const userInput = () => people.forEach((listener) => listener({ isTrusted: true }));
  return { request, userInput };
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

// A two-sheet workbook whose cell.set and edit.undo share one history, as the real engine's do.
function workbook(options: { usedRange?: string; onSet?: (cell: string) => void } = {}) {
  const sheets = [
    {
      name: "Q1",
      cells: { A1: "Pears", B1: "14", A2: "Limes", B2: "23" } as Record<string, string>,
    },
    { name: "Q2", cells: { A1: "Figs", B1: "7" } as Record<string, string> },
  ];
  const state = { active: 0, selection: "B3", gets: 0, normalize: (input: string) => input };
  const history: string[] = [];
  const set = (cell: string, input: string) => {
    history.push(JSON.stringify(sheets.map((sheet) => sheet.cells)));
    sheets[state.active]!.cells[cell] = input;
  };
  const harness = mount("gridcraft", {
    docInspect: async () => ({
      activeSheet: state.active,
      selection: state.selection,
      sheets: sheets.map((sheet) => ({
        name: sheet.name,
        usedRange: options.usedRange ?? "A1:B2",
      })),
    }),
    request: async (_: string, args: { cell: string }) => {
      state.gets += 1;
      return { input: sheets[state.active]!.cells[args.cell] ?? "" };
    },
    execute: async (command: string, args: { cell?: string; input?: string }) => {
      if (command === "cell.set") {
        options.onSet?.(args.cell!);
        set(args.cell!, state.normalize(args.input!));
      } else if (command === "edit.undo") {
        const previous = JSON.parse(history.pop()!) as Record<string, string>[];
        previous.forEach((cells, index) => (sheets[index]!.cells = cells));
      }
    },
  });
  return { ...harness, sheets, state, set };
}

it("keeps a sheet's selection, lists an empty selected cell and says when a read was cut short", async () => {
  const book = workbook();
  const read = await book.request({ type: "readElements" });
  expect(read.data).toMatchObject({ selection: "B3", truncated: false });
  expect(read.data.elements).toContainEqual(expect.objectContaining({ id: "B3", text: "" }));
  const sparse = workbook({ usedRange: "A1:ZZ100000" });
  const wide = await sparse.request({ type: "readElements" });
  expect(wide.ok).toBe(true);
  expect(wide.data.truncated).toBe(true);
  expect(sparse.state.gets).toBeLessThanOrEqual(20_001);
});

it("refuses a write to another sheet than the one read, however the sheet changed", async () => {
  for (const switchSheet of [
    (book: ReturnType<typeof workbook>) => void (book.state.active = 1),
    (book: ReturnType<typeof workbook>) => {
      book.userInput();
      book.state.active = 1;
    },
  ]) {
    const book = workbook();
    await book.request({ type: "readElements" });
    switchSheet(book);
    const write = await book.request({
      type: "updateElements",
      elements: [{ id: "B3", text: "=SUM(B1:B2)" }],
    });
    expect(write.ok).toBe(false);
    expect(book.sheets.map((sheet) => sheet.cells.B3)).toEqual([undefined, undefined]);
    book.state.active = 0;
    const again = await book.request({
      type: "updateElements",
      elements: [{ id: "B3", text: "=SUM(B1:B2)" }],
    });
    expect(again.ok).toBe(true);
    expect(book.sheets[0]!.cells.B3).toBe("=SUM(B1:B2)");
  }
});

it("refuses to overwrite a cell that changed since it was read", async () => {
  const book = workbook();
  await book.request({ type: "readElements" });
  book.set("B3", "typed by the person");
  const write = await book.request({ type: "updateElements", elements: [{ id: "B3", text: "5" }] });
  expect(write.ok).toBe(false);
  expect(book.sheets[0]!.cells.B3).toBe("typed by the person");
});

it("undoes a write whose read-back failed, so a retry applies once", async () => {
  const book = workbook();
  await book.request({ type: "readElements" });
  book.state.normalize = (input) => input.toUpperCase();
  const failed = await book.request({
    type: "updateElements",
    elements: [
      { id: "B3", text: "28" },
      { id: "C3", text: "=sum(b1:b2)" },
    ],
  });
  expect(failed.ok).toBe(false);
  expect(book.sheets[0]!.cells).toEqual({ A1: "Pears", B1: "14", A2: "Limes", B2: "23" });
  const retry = await book.request({
    type: "updateElements",
    elements: [
      { id: "B3", text: "28" },
      { id: "C3", text: "=SUM(B1:B2)" },
    ],
  });
  expect(retry.ok).toBe(true);
  expect(book.sheets[0]!.cells).toMatchObject({ B3: "28", C3: "=SUM(B1:B2)" });
});

it("rolls back only the agent's own write when the person edits another cell mid-batch", async () => {
  let book: ReturnType<typeof workbook>;
  book = workbook({
    onSet: (cell) => {
      if (cell !== "C3") return;
      book.userInput();
      book.set("A1", "Apples");
    },
  });
  await book.request({ type: "readElements" });
  book.state.normalize = (input) => (input === "oops" ? "OOPS" : input);
  const result = await book.request({
    type: "updateElements",
    elements: [
      { id: "B3", text: "28" },
      { id: "C3", text: "oops" },
    ],
  });
  expect(result.ok).toBe(false);
  expect(book.sheets[0]!.cells.A1).toBe("Apples");
  expect(book.sheets[0]!.cells.B3 ?? "").toBe("");
  expect(book.sheets[0]!.cells.C3 ?? "").toBe("");
});

it("undoes a document edit whose read-back failed instead of leaving it applied", async () => {
  const doc = frame(["Trip plan", "Departure 8:15 AM sharp."], (text) =>
    text.replace("teh", "the"),
  );
  const result = await doc.request({
    type: "updateElements",
    elements: [{ id: "b1", find: "8:15 AM", text: "teh 9:30 AM" }],
  });
  expect(result.ok).toBe(false);
  expect(doc.blocks.map((block) => block.text)).toEqual(["Trip plan", "Departure 8:15 AM sharp."]);
});

function solidFrame() {
  type Solid = { name: string; min: number[]; max: number[]; volume: number };
  const history: Solid[][] = [];
  let solids: Solid[] = [];
  let document = "d1";
  const calls: { command: string; args: any }[] = [];
  // Set to make the next cut miss, as SolidCraft does: it succeeds with a warning.
  const engineState = { miss: false, unreadable: false, during: () => {}, reading: () => {} };
  const measure = () => ({
    bodies: solids.map((solid) => ({
      name: solid.name,
      bbox: { min: solid.min, max: solid.max },
      volume_mm3: solid.volume,
      faces: 6,
      closed: true,
    })),
  });
  const change = (
    changed: string[] = [],
    created: string[] = [],
    warning: string | null = null,
  ) => ({
    warning,
    changed_bodies: changed,
    created_bodies: created,
    removed_bodies: [],
  });
  const solidcraft = {
    execute: async (command: string, args: any) => {
      calls.push({ command, args });
      if (command === "inspect.measure") {
        engineState.reading();
        // Fails once something was written, as a read-back would.
        if (engineState.unreadable && history.length) throw new Error("measure failed");
        return measure();
      }
      if (command === "document.inspect") return { undo: history.length, active_sketch: null };
      if (command === "document.list") return { active_document_id: document };
      if (command === "edit.undo") return void (solids = history.pop()!);
      if (command === "file.export_step") return { bytes: 1 };
      history.push(solids.map((solid) => ({ ...solid })));
      if (command === "solid.box") {
        const name = args.body_name ?? "Body1";
        solids.push({
          name,
          min: args.corner,
          max: [args.length, args.width, args.height].map((size, i) => size + args.corner[i]),
          volume: args.length * args.width * args.height,
        });
        return change([], [name]);
      }
      engineState.during();
      if (engineState.miss) return change([], [], "the cut removes no material");
      const [target] = args.targets;
      solids.find((solid) => solid.name === target)!.volume -= 226;
      return change([target]);
    },
  };
  return {
    ...mount("solidcraft", solidcraft),
    calls,
    engineState,
    volumes: () => solids.map((solid) => solid.volume),
    open: (id: string) => void (document = id),
  };
}

const cad = (edit: object) => ({ type: "cadEdit", edit });
const plate = cad({ action: "box", body: "Plate", size: [60, 40, 8] });
const hole = cad({ action: "cut", body: "Plate", diameter: 6, position: [30, 20, 0] });

it("makes a solid, cuts right through it and reads the dimensions back", async () => {
  const doc = solidFrame();
  expect((await doc.request(plate)).ok).toBe(true);
  expect((await doc.request(hole)).ok).toBe(true);
  const cut = doc.calls.findLast((call) => call.command === "solid.cylinder")!.args;
  // Starts below the body and ends above it, so the hole goes all the way through.
  expect([cut.base, cut.height, cut.operation]).toEqual([[30, 20, -1], 10, "cut"]);
  const read = await doc.request({ type: "readElements" });
  expect(read.data.elements).toMatchObject([
    { id: "Plate", type: "body", min: [0, 0, 0], max: [60, 40, 8], volumeMm3: 18_974 },
  ]);
});

it("undoes a cut that misses and says so", async () => {
  const doc = solidFrame();
  await doc.request(plate);
  doc.engineState.miss = true;
  const result = await doc.request(hole);
  expect(result.ok).toBe(false);
  expect(result.data.detail).toContain("The step was undone.");
  expect(doc.volumes()).toEqual([19_200]);
});

it("never undoes once the person has typed during the step", async () => {
  const doc = solidFrame();
  await doc.request(plate);
  doc.engineState.miss = true;
  doc.engineState.during = () => doc.userInput();
  const result = await doc.request(hole);
  expect(result.data.detail).toContain("may still be in the design");
  expect(doc.calls.some((call) => call.command === "edit.undo")).toBe(false);
});

it("refuses a taken name, an unknown body and a different document", async () => {
  const doc = solidFrame();
  await doc.request(plate);
  expect((await doc.request(plate)).ok).toBe(false);
  expect((await doc.request(cad({ ...hole.edit, body: "Lid" }))).ok).toBe(false);
  await doc.request({ type: "readElements" });
  doc.open("d2");
  expect((await doc.request(hole)).ok).toBe(false);
  expect(doc.volumes()).toEqual([19_200]);
});

it("undoes a box whose read-back fails, so a retry adds it once", async () => {
  const doc = solidFrame();
  doc.engineState.unreadable = true;
  const result = await doc.request(plate);
  expect(result.ok).toBe(false);
  expect(result.data.detail).toBe("measure failed The step was undone.");
  expect(doc.volumes()).toEqual([]);
  doc.engineState.unreadable = false;
  expect((await doc.request(plate)).ok).toBe(true);
  expect(doc.volumes()).toEqual([19_200]);
});

it("asks for a fresh read when a failed read-back can't safely be undone", async () => {
  const doc = solidFrame();
  doc.engineState.unreadable = true;
  doc.engineState.reading = () => {
    if (doc.volumes().length) doc.userInput();
  };
  const result = await doc.request(plate);
  expect(result.data.detail).toContain("may still be in the design");
  expect(doc.volumes()).toEqual([19_200]);
  doc.engineState.unreadable = false;
  doc.engineState.reading = () => {};
  expect((await doc.request(hole)).data.detail).toContain("Read the design again");
  await doc.request({ type: "readElements" });
  expect((await doc.request(hole)).ok).toBe(true);
});

it("writes nothing when the person types or switches design while it prepares", async () => {
  type Doc = ReturnType<typeof solidFrame>;
  for (const interrupt of [(doc: Doc) => doc.userInput(), (doc: Doc) => doc.open("d2")]) {
    const doc = solidFrame();
    doc.engineState.reading = () => interrupt(doc);
    const result = await doc.request(plate);
    expect(result.data.detail).toContain("Nothing was changed");
    expect(doc.volumes()).toEqual([]);
  }
});

it("exports STEP only as a download with a safe name", async () => {
  const doc = solidFrame();
  expect((await doc.request(cad({ action: "exportStep" }))).ok).toBe(false);
  await doc.request(plate);
  await doc.request(cad({ action: "exportStep", fileName: "../../part.step" }));
  expect(doc.calls.at(-1)).toEqual({
    command: "file.export_step",
    args: { path: "/downloads/..-..-part.step" },
  });
});
