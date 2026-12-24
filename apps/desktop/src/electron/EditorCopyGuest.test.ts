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

function open(id: string, answer: "copies" | "refuses" | "is taken" = "copies", focused = true) {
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
  NodeVM.runInNewContext(editorCopyScript(id).replace(/^<script>|<\/script>$/g, ""), {
    window,
    document: { execCommand },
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
  return { window, clipboard, copied, blocked, execute };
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
  expect(presses("effectcraft", ...all)).toEqual(["b"]);
  expect(presses("filmcraft", ...all)).toEqual(["b"]);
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
  }
});

it("passes browser copy, cut and paste events through to EffectCraft and FilmCraft", () => {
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

it("resends Cmd+V when no text paste follows, and drops it when text arrives", async () => {
  for (const id of ["effectcraft", "filmcraft"]) {
    const editor = open(id);
    const seen: string[] = [];
    editor.window.addEventListener("keydown", (event) => {
      const key = event as KeyboardEvent;
      seen.push(`key:${key.key}:${key.shiftKey ? "shift" : "plain"}:${key.repeat}`);
    });
    editor.window.addEventListener("paste", (event) => {
      const text = (event as ReturnType<typeof paste>).clipboardData.getData("text/plain");
      if (text) seen.push(`paste:${text}`);
    });
    const pressV = (shiftKey = false, repeat = false) => {
      const down = new Event("keydown", { cancelable: true });
      expect(
        editor.window.dispatchEvent(
          Object.assign(down, {
            key: shiftKey ? "V" : "v",
            code: "KeyV",
            metaKey: true,
            ctrlKey: false,
            altKey: false,
            shiftKey,
            repeat,
          }),
        ),
      ).toBe(true);
    };

    // Picture-only clipboard (no text): the held key press is resent once.
    pressV();
    editor.window.dispatchEvent(paste({ Files: "" }));
    // A later textless paste without a key press must not replay the earlier key press.
    editor.window.dispatchEvent(paste({ Files: "" }));
    // Empty clipboard text: also resent once.
    pressV();
    editor.window.dispatchEvent(paste({ "text/plain": "" }));
    // Shift+V with a picture-only clipboard keeps Shift on the resent key press.
    pressV(true);
    editor.window.dispatchEvent(paste({ Files: "" }));
    // Text on the clipboard: only the paste event reaches the editor, never the key press.
    pressV();
    editor.window.dispatchEvent(paste({ "text/plain": `${id}: 1 item` }));
    await nextTask();
    expect(seen).toEqual([
      "key:v:plain:false",
      "key:v:plain:false",
      "key:V:shift:false",
      `paste:${id}: 1 item`,
    ]);
  }

  // NoteCraft must keep holding back V even on a picture-only paste or with no paste event.
  const notecraft = open("notecraft");
  const keys: string[] = [];
  notecraft.window.addEventListener("keydown", (event) => keys.push((event as KeyboardEvent).key));
  const down = new Event("keydown", { cancelable: true });
  notecraft.window.dispatchEvent(
    Object.assign(down, { key: "v", code: "KeyV", metaKey: true, shiftKey: false }),
  );
  notecraft.window.dispatchEvent(paste({ Files: "" }));
  await nextTask();
  expect(keys).toEqual([]);
});

it("delivers Cmd+V in the next task when no paste event follows", async () => {
  for (const id of ["effectcraft", "filmcraft"]) {
    const editor = open(id);
    const seen: string[] = [];
    editor.window.addEventListener("keydown", (event) => {
      const key = event as KeyboardEvent;
      seen.push(`key:${key.key}:${key.shiftKey ? "shift" : "plain"}`);
    });
    const down = new Event("keydown", { cancelable: true });
    editor.window.dispatchEvent(
      Object.assign(down, { key: "v", code: "KeyV", metaKey: true, shiftKey: false }),
    );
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
    const pressV = (shiftKey = false) => {
      const down = new Event("keydown", { cancelable: true });
      editor.window.dispatchEvent(
        Object.assign(down, {
          key: shiftKey ? "V" : "v",
          code: "KeyV",
          metaKey: true,
          shiftKey,
        }),
      );
    };

    // First key press gets text paste; second gets a textless paste.
    pressV(false);
    pressV(true);
    editor.window.dispatchEvent(paste({ "text/plain": "first" }));
    editor.window.dispatchEvent(paste({ Files: "" }));
    await nextTask();
    // First key press gets text paste; second gets no paste event at all.
    pressV(false);
    pressV(true);
    editor.window.dispatchEvent(paste({ "text/plain": "second" }));
    await nextTask();
    // Neither key press gets a paste event: both are delivered in order.
    pressV(false);
    pressV(true);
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

it("delivers one paste per repeat when Cmd+V is held in EffectCraft and FilmCraft", async () => {
  for (const id of ["effectcraft", "filmcraft"]) {
    const editor = open(id);
    const seen: string[] = [];
    editor.window.addEventListener("keydown", (event) => {
      seen.push(`key:${(event as KeyboardEvent).repeat}`);
    });
    editor.window.addEventListener("paste", (event) => {
      const text = (event as ReturnType<typeof paste>).clipboardData.getData("text/plain");
      if (text) seen.push(`paste:${text}`);
    });
    for (const repeat of [false, true, true]) {
      const down = new Event("keydown", { cancelable: true });
      expect(
        editor.window.dispatchEvent(
          Object.assign(down, {
            key: "v",
            code: "KeyV",
            metaKey: true,
            ctrlKey: false,
            altKey: false,
            shiftKey: false,
            repeat,
          }),
        ),
      ).toBe(true);
      editor.window.dispatchEvent(paste({ "text/plain": "copied" }));
    }
    await nextTask();
    expect(seen).toEqual(["paste:copied", "paste:copied", "paste:copied"]);
  }
});
