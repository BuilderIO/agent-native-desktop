import * as NodeVM from "node:vm";
import { expect, it, vi } from "vite-plus/test";
import { editorCopyScript } from "./EditorCopyGuest.ts";

class Transfer {
  readonly data: Record<string, string> = {};
  get types() {
    return Object.keys(this.data);
  }
  setData(type: string, text: string) {
    this.data[type] = text;
  }
  getData(type: string) {
    return this.data[type] ?? "";
  }
}
const clipboardEvent = (type: string, clipboardData = new Transfer()) =>
  Object.assign(new Event(type, { cancelable: true }), { clipboardData });

type FakeElement = EventTarget & {
  tagName: string;
  isContentEditable?: boolean;
  isConnected?: boolean;
};

const fakeElement = (tagName: string, options?: { isContentEditable?: boolean }): FakeElement =>
  Object.assign(new EventTarget(), {
    tagName,
    isContentEditable: options?.isContentEditable ?? false,
    isConnected: true,
  });

function open(
  id: string,
  answer: "copies" | "refuses" | "is taken" = "copies",
  focused = true,
  initialActive: FakeElement | null = fakeElement("CANVAS"),
) {
  const execute = vi.fn(async (_command: string, _args: object) => undefined);
  const window = Object.assign(new EventTarget(), {
    event: undefined as Event | undefined,
    wordcraft: { uiInspect: async () => ({ focused }), execute },
  });
  const copied: Record<string, string>[] = [];
  const blocked = vi.fn(async (_items: unknown[]) => undefined);
  const clipboard = {
    writeText: async (_text: string) => undefined,
    write: blocked as (items: unknown[]) => Promise<undefined>,
  };
  const execCommand = () => {
    if (answer !== "copies") return answer === "is taken";
    const event = clipboardEvent("copy");
    window.dispatchEvent(event);
    copied.push(event.clipboardData.data);
    return true;
  };
  const doc = {
    activeElement: initialActive,
    execCommand,
  };
  NodeVM.runInNewContext(editorCopyScript(id).replace(/^<script>|<\/script>$/g, ""), {
    window,
    document: doc,
    navigator: { clipboard },
    DOMException,
    DataTransfer: Transfer,
    ClipboardEvent: function (type: string, fields: { clipboardData: Transfer }) {
      return clipboardEvent(type, fields.clipboardData);
    },
    KeyboardEvent: function (
      type: string,
      { bubbles = false, cancelable = false, ...fields }: KeyboardEventInit,
    ) {
      return Object.assign(new Event(type, { bubbles, cancelable }), fields);
    },
    setTimeout,
    clearTimeout,
  });
  return {
    window,
    document: doc,
    clipboard,
    copied,
    blocked,
    execute,
    setActiveElement: (el: FakeElement | null) => {
      doc.activeElement = el;
    },
  };
}

const item = (contents: Record<string, string>) => ({
  types: Object.keys(contents),
  getType: async (type: string) => new Blob([contents[type]!], { type }),
});

it("puts copied text on the clipboard with the browser's copy command", async () => {
  const { window, clipboard, copied, blocked } = open("notecraft");
  await clipboard.writeText("plain");
  await clipboard.write([item({ "text/html": "<b>bold</b>", "text/plain": "bold" })]);
  expect(copied).toEqual([
    { "text/plain": "plain" },
    { "text/html": "<b>bold</b>", "text/plain": "bold" },
  ]);
  // Later copies are the editor's own again.
  expect(window.dispatchEvent(clipboardEvent("copy"))).toBe(true);
  expect(blocked).not.toHaveBeenCalled();
});

it("fills in the copy the editor is already handling", async () => {
  const { window, clipboard, copied } = open("notecraft");
  const cut = clipboardEvent("cut");
  window.event = cut;
  await clipboard.writeText("plain");
  expect(cut.clipboardData.data).toEqual({ "text/plain": "plain" });
  expect(cut.defaultPrevented).toBe(true);
  expect(copied).toEqual([]);
});

it("tells the editor when nothing was copied, and leaves pictures to the browser", async () => {
  for (const answer of ["refuses", "is taken"] as const)
    await expect(open("notecraft", answer).clipboard.writeText("plain")).rejects.toThrow(
      "Could not copy",
    );
  const { clipboard, copied, blocked } = open("notecraft");
  const picture = [item({ "image/png": "" })];
  await clipboard.write(picture);
  expect(blocked).toHaveBeenCalledWith(picture);
  expect(copied).toEqual([]);
});

it("leaves FigCraft and Excalidraw, whose frames may use the clipboard, alone", () => {
  expect(editorCopyScript("figcraft") + editorCopyScript("excalidraw")).toBe("");
});

const paste = (contents: Record<string, string>) => {
  const event = clipboardEvent("paste");
  for (const [type, text] of Object.entries(contents)) event.clipboardData.setData(type, text);
  return event;
};

it("hands pasted text to WordCraft's page, and its own copy with the formatting", async () => {
  const { window, clipboard, execute } = open("wordcraft");
  window.dispatchEvent(paste({ "text/plain": "one", "text/html": "<b>one</b>" }));
  await vi.waitFor(() =>
    expect(execute.mock.lastCall).toEqual(["edit.paste", { text: "one", html: "<b>one</b>" }]),
  );
  await clipboard.writeText("two");
  window.dispatchEvent(paste({ "text/plain": "two" }));
  await vi.waitFor(() =>
    expect(execute.mock.lastCall).toEqual(["edit.paste", { text: "two", privateClipboard: true }]),
  );
});

it("leaves a paste into one of WordCraft's text fields, or of a picture, to WordCraft", async () => {
  const field = open("wordcraft", "copies", false);
  const received: string[] = [];
  field.window.addEventListener("paste", (event) =>
    received.push((event as ReturnType<typeof paste>).clipboardData.getData("text/plain")),
  );
  field.window.dispatchEvent(paste({ "text/plain": "find me" }));
  await vi.waitFor(() => expect(received).toEqual(["find me"]));
  expect(field.execute).not.toHaveBeenCalled();

  const page = open("wordcraft");
  // Taking over a paste always cancels the browser's own.
  expect(page.window.dispatchEvent(paste({ Files: "" }))).toBe(true);
});

// What reaches the editor after pressing these keys with Cmd (or the given modifiers).
const presses = (
  id: string,
  ...keys: [
    key: string,
    code: string,
    shiftKey?: boolean,
    modifiers?: { ctrlKey?: boolean; metaKey?: boolean; altKey?: boolean },
  ][]
) => {
  const { window } = open(id);
  const received: string[] = [];
  window.addEventListener("keydown", (event) => received.push((event as KeyboardEvent).key));
  for (const [key, code, shiftKey = false, modifiers] of keys) {
    const down = new Event("keydown", { cancelable: true });
    const event = Object.assign(down, {
      key,
      code,
      metaKey: true,
      ctrlKey: false,
      altKey: false,
      shiftKey,
      ...modifiers,
    });
    // Cancelling the key press would stop the browser's own copy or paste too.
    expect(window.dispatchEvent(event)).toBe(true);
  }
  return received;
};

const pressesInField = (
  id: string,
  field: FakeElement,
  ...keys: Parameters<typeof presses>[1][]
) => {
  const { window } = open(id, "copies", true, field);
  const received: string[] = [];
  window.addEventListener("keydown", (event) => received.push((event as KeyboardEvent).key));
  for (const [key, code, shiftKey = false, modifiers] of keys) {
    const down = new Event("keydown", { cancelable: true });
    const event = Object.assign(down, {
      key,
      code,
      metaKey: true,
      ctrlKey: false,
      altKey: false,
      shiftKey,
      ...modifiers,
    });
    expect(window.dispatchEvent(event)).toBe(true);
  }
  return received;
};

it("keeps shortcuts from editors that also act on the browser's event", () => {
  const all: Parameters<typeof presses>[1][] = [
    ["c", "KeyC"],
    ["x", "KeyX"],
    ["v", "KeyV"],
    ["V", "KeyV", true],
    ["b", "KeyB"],
  ];
  expect(presses("deckcraft", ...all)).toEqual(["V", "b"]);
  expect(presses("wordcraft", ...all)).toEqual(["c", "x", "V", "b"]);
  expect(presses("notecraft", ...all)).toEqual(["c", "x", "b"]);
  // On the canvas, EffectCraft and FilmCraft keep Cmd+C/X keydown (dropping the paired browser
  // copy/cut event) and hold Cmd+V/Shift+V until the paste event decides.
  expect(presses("effectcraft", ...all)).toEqual(["c", "x", "b"]);
  expect(presses("filmcraft", ...all)).toEqual(["c", "x", "b"]);
  // Inside an open text field, all C/X/V key presses are held back so browser clipboard events run.
  for (const field of [
    fakeElement("INPUT"),
    fakeElement("TEXTAREA"),
    fakeElement("DIV", { isContentEditable: true }),
  ]) {
    expect(pressesInField("effectcraft", field, ...all)).toEqual(["b"]);
    expect(pressesInField("filmcraft", field, ...all)).toEqual(["b"]);
  }
  expect(presses("gridcraft", ...all)).toEqual(["c", "x", "v", "V", "b"]);
});

it("keeps non-clipboard chords and Ctrl shortcuts working in EffectCraft and FilmCraft", () => {
  for (const id of ["effectcraft", "filmcraft"]) {
    for (const mod of [
      { metaKey: true, ctrlKey: false },
      { metaKey: false, ctrlKey: true },
    ]) {
      expect(
        presses(
          id,
          ["c", "KeyC", false, mod],
          ["x", "KeyX", false, mod],
          ["v", "KeyV", false, mod],
          ["V", "KeyV", true, mod],
          ["C", "KeyC", true, mod],
          ["X", "KeyX", true, mod],
          ["c", "KeyC", false, { ...mod, altKey: true }],
          ["v", "KeyV", false, { ...mod, altKey: true }],
          ["d", "KeyD", false, mod],
          ["?", "Slash", true, mod],
        ),
      ).toEqual(["c", "x", "C", "X", "c", "v", "d", "?"]);
      expect(
        pressesInField(
          id,
          fakeElement("INPUT"),
          ["c", "KeyC", false, mod],
          ["x", "KeyX", false, mod],
          ["v", "KeyV", false, mod],
          ["V", "KeyV", true, mod],
          ["C", "KeyC", true, mod],
          ["X", "KeyX", true, mod],
          ["c", "KeyC", false, { ...mod, altKey: true }],
          ["v", "KeyV", false, { ...mod, altKey: true }],
          ["d", "KeyD", false, mod],
          ["?", "Slash", true, mod],
        ),
      ).toEqual(["C", "X", "c", "v", "d", "?"]);
    }
  }
});

it("finds those shortcuts on other keyboards as the editors do", () => {
  // Russian: V is the key with м. Dvorak: the key in V's place types k.
  expect(
    presses("deckcraft", ["м", "KeyV"], ["и", "KeyB"], ["k", "KeyV"], ["v", "Period"]),
  ).toEqual(["и", "k"]);
  for (const id of ["effectcraft", "filmcraft"]) {
    expect(
      presses(
        id,
        ["м", "KeyV"],
        ["М", "KeyV", true],
        ["и", "KeyB"],
        ["k", "KeyV"],
        ["v", "Period"],
      ),
    ).toEqual(["и", "k"]);
    expect(
      pressesInField(
        id,
        fakeElement("INPUT"),
        ["с", "KeyC"],
        ["м", "KeyV"],
        ["и", "KeyB"],
        ["k", "KeyV"],
      ),
    ).toEqual(["и", "k"]);
  }
});

it("passes menu copy, cut and paste events through to EffectCraft and FilmCraft", () => {
  for (const id of ["effectcraft", "filmcraft"]) {
    const editor = open(id);
    const seen: string[] = [];
    editor.window.addEventListener("cut", (event) => {
      editor.window.event = event;
      void editor.clipboard.writeText(`${id}: 1 item`);
      seen.push("cut");
    });
    editor.window.addEventListener("paste", (event) => {
      const text = (event as ReturnType<typeof paste>).clipboardData.getData("text/plain");
      seen.push(`paste:${text}`);
    });
    const cut = clipboardEvent("cut");
    editor.window.dispatchEvent(cut);
    expect(cut.clipboardData.data).toEqual({ "text/plain": `${id}: 1 item` });
    expect(cut.defaultPrevented).toBe(true);

    const external = paste({ "text/plain": "<svg/>" });
    expect(editor.window.dispatchEvent(external)).toBe(true);
    expect(seen).toEqual(["cut", "paste:<svg/>"]);
  }

  // Copying in one editor puts plain text on the clipboard that another editor receives on paste.
  const source = open("effectcraft");
  const target = open("filmcraft");
  source.window.addEventListener("copy", (event) => {
    source.window.event = event;
    void source.clipboard.writeText("copied from EffectCraft");
  });
  const received: string[] = [];
  target.window.addEventListener("paste", (event) => {
    received.push((event as ReturnType<typeof paste>).clipboardData.getData("text/plain"));
  });
  const copy = clipboardEvent("copy");
  source.window.dispatchEvent(copy);
  target.window.dispatchEvent(paste(copy.clipboardData.data));
  expect(received).toEqual(["copied from EffectCraft"]);
});

// oxlint-disable-next-line effecttsgo/global-timers, t3code/no-real-time-wait-in-tests -- Tests real next-task ordering against the paste event.
const nextTask = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

const keyEvent = (
  key: string,
  code: string,
  options?: { shiftKey?: boolean; repeat?: boolean; ctrlKey?: boolean; metaKey?: boolean },
) =>
  Object.assign(new Event("keydown", { cancelable: true }), {
    key,
    code,
    metaKey: options?.metaKey ?? true,
    ctrlKey: options?.ctrlKey ?? false,
    altKey: false,
    shiftKey: options?.shiftKey ?? false,
    repeat: options?.repeat ?? false,
  });

it("uses keydown on canvas for C/X and own/picture-only/Shift V, while keeping external text paste", async () => {
  for (const id of ["effectcraft", "filmcraft"]) {
    const editor = open(id);
    const seen: string[] = [];
    editor.window.addEventListener("keydown", (event) => {
      const key = event as KeyboardEvent;
      seen.push(`key:${key.key}:${key.shiftKey ? "shift" : "plain"}:${key.repeat}`);
      // Simulate the editor writing to the clipboard after receiving Cmd+C/X via keydown.
      if (key.key === "c") void editor.clipboard.writeText(`${id}: 1 item`);
      if (key.key === "x") void editor.clipboard.writeText(`${id}: cut item`);
    });
    for (const type of ["copy", "cut"] as const)
      editor.window.addEventListener(type, () => seen.push(`clip:${type}`));
    editor.window.addEventListener("paste", (event) => {
      const text = (event as ReturnType<typeof paste>).clipboardData.getData("text/plain");
      if (text) seen.push(`paste:${text}`);
    });

    // Properties or timeline canvas focus: Cmd+C passes keydown, writes to OS clipboard via
    // execCommand("copy") without being suppressed, and suppresses the paired browser copy event.
    editor.window.dispatchEvent(keyEvent("c", "KeyC"));
    editor.window.dispatchEvent(clipboardEvent("copy"));
    expect(editor.copied).toEqual([{ "text/plain": `${id}: 1 item` }]);

    // Cmd+V with the editor's own copied text suppresses browser paste and resends keydown once,
    // so craft_ui panels like Properties never swallow the paste.
    editor.window.dispatchEvent(keyEvent("v", "KeyV"));
    editor.window.dispatchEvent(paste({ "text/plain": `${id}: 1 item` }));

    // Cmd+X on canvas: passes keydown, writes to clipboard, suppresses paired browser cut event.
    editor.window.dispatchEvent(keyEvent("x", "KeyX"));
    editor.window.dispatchEvent(clipboardEvent("cut"));
    expect(editor.copied.at(-1)).toEqual({ "text/plain": `${id}: cut item` });

    // Picture-only clipboard (no text): the held key press is resent once.
    editor.window.dispatchEvent(keyEvent("v", "KeyV"));
    editor.window.dispatchEvent(paste({ Files: "" }));
    // A later textless paste without a key press must not replay the earlier key press.
    editor.window.dispatchEvent(paste({ Files: "" }));
    // Empty clipboard text: also resent once.
    editor.window.dispatchEvent(keyEvent("v", "KeyV"));
    editor.window.dispatchEvent(paste({ "text/plain": "" }));
    // Shift+V always resends keydown (with Shift) even when external text is on the clipboard.
    editor.window.dispatchEvent(keyEvent("V", "KeyV", { shiftKey: true }));
    editor.window.dispatchEvent(paste({ "text/plain": "<svg/>" }));
    // External text on plain Cmd+V (e.g. SVG from another app): only browser paste reaches editor.
    editor.window.dispatchEvent(keyEvent("v", "KeyV"));
    editor.window.dispatchEvent(paste({ "text/plain": "<svg/>" }));

    await nextTask();
    expect(seen).toEqual([
      "key:c:plain:false",
      "key:v:plain:false",
      "key:x:plain:false",
      "key:v:plain:false",
      "key:v:plain:false",
      "key:V:shift:false",
      "paste:<svg/>",
    ]);
  }

  // NoteCraft must keep holding back V even on a picture-only paste or with no paste event.
  const notecraft = open("notecraft");
  const keys: string[] = [];
  notecraft.window.addEventListener("keydown", (event) => keys.push((event as KeyboardEvent).key));
  notecraft.window.dispatchEvent(keyEvent("v", "KeyV"));
  notecraft.window.dispatchEvent(paste({ Files: "" }));
  await nextTask();
  expect(keys).toEqual([]);
});

it("uses browser copy, cut and paste inside an open text field in EffectCraft and FilmCraft", async () => {
  for (const id of ["effectcraft", "filmcraft"]) {
    const editor = open(id, "copies", true, fakeElement("INPUT"));
    // Even if the editor copied earlier, open text field operations stay on browser clipboard events.
    await editor.clipboard.writeText("90");
    const seen: string[] = [];
    editor.window.addEventListener("keydown", (event) =>
      seen.push(`key:${(event as KeyboardEvent).key}`),
    );
    editor.window.addEventListener("copy", () => seen.push("clip:copy"));
    editor.window.addEventListener("cut", () => seen.push("clip:cut"));
    editor.window.addEventListener("paste", (event) =>
      seen.push(`paste:${(event as ReturnType<typeof paste>).clipboardData.getData("text/plain")}`),
    );

    editor.window.dispatchEvent(keyEvent("c", "KeyC"));
    editor.window.dispatchEvent(clipboardEvent("copy"));
    editor.window.dispatchEvent(keyEvent("x", "KeyX"));
    editor.window.dispatchEvent(clipboardEvent("cut"));
    editor.window.dispatchEvent(keyEvent("v", "KeyV"));
    editor.window.dispatchEvent(paste({ "text/plain": "90" }));
    // A textless paste in an open field must not resend keydown onto the canvas.
    editor.window.dispatchEvent(keyEvent("v", "KeyV"));
    editor.window.dispatchEvent(paste({ Files: "" }));
    await nextTask();
    expect(seen).toEqual(["clip:copy", "clip:cut", "paste:90", "paste:"]);
  }
});

it("delivers exactly one event when focus changes between keydown and clipboard event", async () => {
  for (const id of ["effectcraft", "filmcraft"]) {
    const canvas = fakeElement("CANVAS");
    const input = fakeElement("INPUT");
    const editor = open(id, "copies", true, input);
    await editor.clipboard.writeText(`${id}: 1 item`);

    const seen: string[] = [];
    const onKey = (where: string) => (event: Event) =>
      seen.push(`key@${where}:${(event as KeyboardEvent).key}`);
    editor.window.addEventListener("keydown", onKey("window"));
    canvas.addEventListener("keydown", onKey("canvas"));
    editor.window.addEventListener("copy", () => seen.push("clip:copy"));
    editor.window.addEventListener("paste", (event) =>
      seen.push(`paste:${(event as ReturnType<typeof paste>).clipboardData.getData("text/plain")}`),
    );

    // Fast Enter then Cmd+V: activeElement was INPUT at keydown, moved to CANVAS before paste.
    const downFromInput = keyEvent("v", "KeyV");
    Object.defineProperty(downFromInput, "target", { value: input });
    editor.window.dispatchEvent(downFromInput);
    editor.setActiveElement(canvas);
    editor.window.dispatchEvent(paste({ "text/plain": `${id}: 1 item` }));

    // Reverse transition: CANVAS at keydown(V), moved to INPUT before paste -> paste to INPUT once.
    editor.window.dispatchEvent(keyEvent("v", "KeyV"));
    editor.setActiveElement(input);
    editor.window.dispatchEvent(paste({ "text/plain": `${id}: 1 item` }));

    // Focus moves CANVAS -> INPUT between keydown(C) and copy -> paired copy is still suppressed.
    editor.setActiveElement(canvas);
    editor.window.dispatchEvent(keyEvent("c", "KeyC"));
    editor.setActiveElement(input);
    editor.window.dispatchEvent(clipboardEvent("copy"));

    await nextTask();
    expect(seen).toEqual(["key@canvas:v", `paste:${id}: 1 item`, "key@window:c"]);
  }
});

it("delivers Cmd+V in the next task when no paste event follows on canvas", async () => {
  for (const id of ["effectcraft", "filmcraft"]) {
    const editor = open(id);
    const seen: string[] = [];
    editor.window.addEventListener("keydown", (event) => {
      const key = event as KeyboardEvent;
      seen.push(`key:${key.key}:${key.shiftKey ? "shift" : "plain"}`);
    });
    editor.window.dispatchEvent(keyEvent("v", "KeyV"));
    expect(seen).toEqual([]);
    await nextTask();
    expect(seen).toEqual(["key:v:plain"]);
    // A later menu paste without text must not replay the earlier key press.
    editor.window.dispatchEvent(paste({ Files: "" }));
    await nextTask();
    expect(seen).toEqual(["key:v:plain"]);
  }
});

it("keeps two Cmd+V key presses separate before the first paste event", async () => {
  for (const id of ["effectcraft", "filmcraft"]) {
    const editor = open(id);
    const seen: string[] = [];
    editor.window.addEventListener("keydown", (event) => {
      const key = event as KeyboardEvent;
      seen.push(`key:${key.key}:${key.shiftKey ? "shift" : "plain"}`);
    });
    editor.window.addEventListener("paste", (event) => {
      const text = (event as ReturnType<typeof paste>).clipboardData.getData("text/plain");
      if (text) seen.push(`paste:${text}`);
    });

    // First key press gets external text paste; second gets a textless paste.
    editor.window.dispatchEvent(keyEvent("v", "KeyV"));
    editor.window.dispatchEvent(keyEvent("V", "KeyV", { shiftKey: true }));
    editor.window.dispatchEvent(paste({ "text/plain": "first" }));
    editor.window.dispatchEvent(paste({ Files: "" }));
    await nextTask();
    // First key press gets external text paste; second gets no paste event at all.
    editor.window.dispatchEvent(keyEvent("v", "KeyV"));
    editor.window.dispatchEvent(keyEvent("V", "KeyV", { shiftKey: true }));
    editor.window.dispatchEvent(paste({ "text/plain": "second" }));
    await nextTask();
    // Neither key press gets a paste event: both are delivered in order.
    editor.window.dispatchEvent(keyEvent("v", "KeyV"));
    editor.window.dispatchEvent(keyEvent("V", "KeyV", { shiftKey: true }));
    await nextTask();
    expect(seen).toEqual([
      "paste:first",
      "key:V:shift",
      "paste:second",
      "key:V:shift",
      "key:v:plain",
      "key:V:shift",
    ]);
  }
});

it("delivers one paste per repeat when Cmd+V is held on canvas or in a text field", async () => {
  for (const id of ["effectcraft", "filmcraft"]) {
    // Canvas focus with editor's own copy: once per repeat via keydown.
    const canvasEditor = open(id);
    await canvasEditor.clipboard.writeText("copied");
    const canvasSeen: string[] = [];
    canvasEditor.window.addEventListener("keydown", (event) => {
      canvasSeen.push(`key:${(event as KeyboardEvent).repeat}`);
    });
    canvasEditor.window.addEventListener("paste", () => canvasSeen.push("paste"));
    for (const repeat of [false, true, true]) {
      expect(canvasEditor.window.dispatchEvent(keyEvent("v", "KeyV", { repeat }))).toBe(true);
      canvasEditor.window.dispatchEvent(paste({ "text/plain": "copied" }));
    }
    await nextTask();
    expect(canvasSeen).toEqual(["key:false", "key:true", "key:true"]);

    // Open text field focus: once per repeat via browser paste.
    const fieldEditor = open(id, "copies", true, fakeElement("INPUT"));
    await fieldEditor.clipboard.writeText("copied");
    const fieldSeen: string[] = [];
    fieldEditor.window.addEventListener("keydown", (event) => {
      fieldSeen.push(`key:${(event as KeyboardEvent).repeat}`);
    });
    fieldEditor.window.addEventListener("paste", (event) => {
      const text = (event as ReturnType<typeof paste>).clipboardData.getData("text/plain");
      if (text) fieldSeen.push(`paste:${text}`);
    });
    for (const repeat of [false, true, true]) {
      expect(fieldEditor.window.dispatchEvent(keyEvent("v", "KeyV", { repeat }))).toBe(true);
      fieldEditor.window.dispatchEvent(paste({ "text/plain": "copied" }));
    }
    await nextTask();
    expect(fieldSeen).toEqual(["paste:copied", "paste:copied", "paste:copied"]);
  }
});
