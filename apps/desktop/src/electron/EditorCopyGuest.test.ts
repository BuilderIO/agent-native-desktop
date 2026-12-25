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

const withFakeTimers = async (run: () => Promise<void>) => {
  vi.useFakeTimers();
  try {
    await run();
  } finally {
    vi.useRealTimers();
  }
};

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

it("delivers exactly one copy, cut or paste on canvas across same-task, delayed and missing events", async () => {
  await withFakeTimers(async () => {
    const delays = [0, 5, 50, 400, "never"] as const;
    for (const id of ["effectcraft", "filmcraft"]) {
      for (const delay of delays) {
        const editor = open(id);
        const seen: string[] = [];
        editor.window.addEventListener("keydown", (event) => {
          const key = event as KeyboardEvent;
          seen.push(`key:${key.key}:${key.shiftKey ? "shift" : "plain"}:${key.repeat}`);
          if (key.key === "c") void editor.clipboard.writeText(`${id}: 1 item`);
          if (key.key === "x") void editor.clipboard.writeText(`${id}: cut item`);
        });
        for (const type of ["copy", "cut"] as const)
          editor.window.addEventListener(type, () => seen.push(`clip:${type}`));
        editor.window.addEventListener("paste", (event) => {
          const text = (event as ReturnType<typeof paste>).clipboardData.getData("text/plain");
          if (text) seen.push(`paste:${text}`);
        });

        const deliver = async (event: Event) => {
          if (delay === "never") {
            await vi.advanceTimersByTimeAsync(1100);
            return;
          }
          if (delay > 0) await vi.advanceTimersByTimeAsync(delay);
          editor.window.dispatchEvent(event);
          await vi.advanceTimersByTimeAsync(1100);
        };

        // Properties or timeline canvas focus: Cmd+C passes keydown, writes to OS clipboard, and
        // drops the paired browser copy event at every arrival delay.
        editor.window.dispatchEvent(keyEvent("c", "KeyC"));
        await deliver(clipboardEvent("copy"));
        expect(editor.copied).toEqual([{ "text/plain": `${id}: 1 item` }]);

        // Cmd+V with the editor's own copied text delivers keydown once and drops paste.
        editor.window.dispatchEvent(keyEvent("v", "KeyV"));
        await deliver(paste({ "text/plain": `${id}: 1 item` }));

        // Cmd+X on canvas: passes keydown, writes to clipboard, drops paired browser cut event.
        editor.window.dispatchEvent(keyEvent("x", "KeyX"));
        await deliver(clipboardEvent("cut"));
        expect(editor.copied.at(-1)).toEqual({ "text/plain": `${id}: cut item` });

        // Picture-only clipboard (no text): keydown resent once.
        editor.window.dispatchEvent(keyEvent("v", "KeyV"));
        await deliver(paste({ Files: "" }));
        // A later textless menu paste without a key press must not replay the earlier key press.
        editor.window.dispatchEvent(paste({ Files: "" }));

        // Empty clipboard text: keydown resent once.
        editor.window.dispatchEvent(keyEvent("v", "KeyV"));
        await deliver(paste({ "text/plain": "" }));

        // Shift+V always delivers keydown (with Shift) once, even with external text.
        editor.window.dispatchEvent(keyEvent("V", "KeyV", { shiftKey: true }));
        await deliver(paste({ "text/plain": "<svg/>" }));

        // External text on plain Cmd+V: browser paste arrives cleanly across 0, 5, 50 and 400 ms;
        // only when no paste event ever comes does the 1 s fallback resend keydown once.
        editor.window.dispatchEvent(keyEvent("v", "KeyV"));
        await deliver(paste({ "text/plain": "<svg/>" }));

        const externalOutcome = delay === "never" ? "key:v:plain:false" : "paste:<svg/>";
        expect(seen).toEqual([
          "key:c:plain:false",
          "key:v:plain:false",
          "key:x:plain:false",
          "key:v:plain:false",
          "key:v:plain:false",
          "key:V:shift:false",
          externalOutcome,
        ]);
      }
    }

    // NoteCraft must keep holding back V even on a picture-only paste or with no paste event.
    const notecraft = open("notecraft");
    const keys: string[] = [];
    notecraft.window.addEventListener("keydown", (event) =>
      keys.push((event as KeyboardEvent).key),
    );
    notecraft.window.dispatchEvent(keyEvent("v", "KeyV"));
    notecraft.window.dispatchEvent(paste({ Files: "" }));
    await vi.advanceTimersByTimeAsync(1100);
    expect(keys).toEqual([]);
  });
});

it("keeps clipboard contents on cut then paste when the browser cut event arrives late", async () => {
  await withFakeTimers(async () => {
    for (const id of ["effectcraft", "filmcraft"]) {
      for (const delay of [5, 50, 400]) {
        const editor = open(id);
        let selected: string | null = "Ocean_Sunset.mp4";
        let internalClipboard: string | null = null;
        const pasted: string[] = [];

        const runCut = () => {
          internalClipboard = selected;
          selected = null;
          void editor.clipboard.writeText(internalClipboard ?? "");
        };
        editor.window.addEventListener("keydown", (event) => {
          const key = event as KeyboardEvent;
          if (key.key === "x") runCut();
          if (key.key === "v" && internalClipboard) pasted.push(internalClipboard);
        });
        // A second cut arriving late would find nothing selected and clear the clipboard.
        editor.window.addEventListener("cut", () => runCut());
        editor.window.addEventListener("paste", () => {
          if (internalClipboard) pasted.push(internalClipboard);
        });

        editor.window.dispatchEvent(keyEvent("x", "KeyX"));
        await vi.advanceTimersByTimeAsync(delay);
        editor.window.dispatchEvent(clipboardEvent("cut"));
        expect(internalClipboard).toBe("Ocean_Sunset.mp4");
        expect(editor.copied).toEqual([{ "text/plain": "Ocean_Sunset.mp4" }]);

        editor.window.dispatchEvent(keyEvent("v", "KeyV"));
        await vi.advanceTimersByTimeAsync(delay);
        editor.window.dispatchEvent(paste({ "text/plain": "Ocean_Sunset.mp4" }));
        await vi.advanceTimersByTimeAsync(1100);
        expect(pasted).toEqual(["Ocean_Sunset.mp4"]);
      }
    }
  });
});

it("uses browser copy, cut and paste inside an open text field across all arrival delays", async () => {
  await withFakeTimers(async () => {
    for (const id of ["effectcraft", "filmcraft"]) {
      for (const delay of [0, 5, 50, 400, "never"] as const) {
        const editor = open(id, "copies", true, fakeElement("INPUT"));
        // Even if the editor copied earlier, open text field operations stay on browser events.
        await editor.clipboard.writeText("90");
        const seen: string[] = [];
        editor.window.addEventListener("keydown", (event) =>
          seen.push(`key:${(event as KeyboardEvent).key}`),
        );
        editor.window.addEventListener("copy", () => seen.push("clip:copy"));
        editor.window.addEventListener("cut", () => seen.push("clip:cut"));
        editor.window.addEventListener("paste", (event) =>
          seen.push(
            `paste:${(event as ReturnType<typeof paste>).clipboardData.getData("text/plain")}`,
          ),
        );

        const deliver = async (event: Event) => {
          if (delay === "never") {
            await vi.advanceTimersByTimeAsync(1100);
            return;
          }
          if (delay > 0) await vi.advanceTimersByTimeAsync(delay);
          editor.window.dispatchEvent(event);
          await vi.advanceTimersByTimeAsync(1100);
        };

        editor.window.dispatchEvent(keyEvent("c", "KeyC"));
        await deliver(clipboardEvent("copy"));
        editor.window.dispatchEvent(keyEvent("x", "KeyX"));
        await deliver(clipboardEvent("cut"));
        editor.window.dispatchEvent(keyEvent("v", "KeyV"));
        await deliver(paste({ "text/plain": "90" }));
        // A textless paste in an open field must not resend keydown onto the canvas.
        editor.window.dispatchEvent(keyEvent("v", "KeyV"));
        await deliver(paste({ Files: "" }));

        expect(seen).toEqual(
          delay === "never" ? [] : ["clip:copy", "clip:cut", "paste:90", "paste:"],
        );
      }
    }
  });
});

it("does not swallow a menu copy after a key press the editor cancelled itself", async () => {
  await withFakeTimers(async () => {
    for (const id of ["effectcraft", "filmcraft"]) {
      const editor = open(id);
      const seen: string[] = [];
      editor.window.addEventListener("keydown", (event) => {
        event.preventDefault();
        seen.push(`key:${(event as KeyboardEvent).key}`);
      });
      editor.window.addEventListener("copy", () => seen.push("menu:copy"));
      editor.window.addEventListener("cut", () => seen.push("menu:cut"));

      editor.window.dispatchEvent(keyEvent("c", "KeyC"));
      editor.window.dispatchEvent(clipboardEvent("copy"));

      editor.window.dispatchEvent(keyEvent("x", "KeyX"));
      await vi.advanceTimersByTimeAsync(50);
      editor.window.dispatchEvent(clipboardEvent("cut"));

      expect(seen).toEqual(["key:c", "menu:copy", "key:x", "menu:cut"]);
    }
  });
});

it("clears last-copied state after a picture or non-plain-text write so outside text pastes", async () => {
  await withFakeTimers(async () => {
    for (const id of ["effectcraft", "filmcraft"]) {
      const editor = open(id);
      const seen: string[] = [];
      editor.window.addEventListener("keydown", (event) =>
        seen.push(`key:${(event as KeyboardEvent).key}`),
      );
      editor.window.addEventListener("paste", (event) =>
        seen.push(
          `paste:${(event as ReturnType<typeof paste>).clipboardData.getData("text/plain")}`,
        ),
      );

      // App copies text A, then writes a picture, then the user copies text A in another app.
      await editor.clipboard.writeText("text A");
      await editor.clipboard.write([item({ "image/png": "" })]);
      editor.window.dispatchEvent(keyEvent("v", "KeyV"));
      await vi.advanceTimersByTimeAsync(50);
      editor.window.dispatchEvent(paste({ "text/plain": "text A" }));

      // App copies text B, then writes HTML without text/plain, then outside text B is pasted.
      await editor.clipboard.writeText("text B");
      await editor.clipboard.write([item({ "text/html": "<b>only html</b>" })]);
      editor.window.dispatchEvent(keyEvent("v", "KeyV"));
      await vi.advanceTimersByTimeAsync(50);
      editor.window.dispatchEvent(paste({ "text/plain": "text B" }));

      await vi.advanceTimersByTimeAsync(1100);
      expect(seen).toEqual(["paste:text A", "paste:text B"]);
    }
  });
});

it("keeps outside text on plain Cmd+V after an eventless Cmd+Shift+V", async () => {
  await withFakeTimers(async () => {
    for (const id of ["effectcraft", "filmcraft"]) {
      // Case 1: Cmd+Shift+V fires its 1 s fallback first, then plain Cmd+V pastes outside text.
      const afterFallback = open(id);
      const seenAfter: string[] = [];
      afterFallback.window.addEventListener("keydown", (event) => {
        const key = event as KeyboardEvent;
        seenAfter.push(`key:${key.key}:${key.shiftKey ? "shift" : "plain"}`);
      });
      afterFallback.window.addEventListener("paste", (event) =>
        seenAfter.push(
          `paste:${(event as ReturnType<typeof paste>).clipboardData.getData("text/plain")}`,
        ),
      );
      afterFallback.window.dispatchEvent(keyEvent("V", "KeyV", { shiftKey: true }));
      await vi.advanceTimersByTimeAsync(1000);
      expect(seenAfter).toEqual(["key:V:shift"]);
      afterFallback.window.dispatchEvent(keyEvent("v", "KeyV"));
      await vi.advanceTimersByTimeAsync(20);
      afterFallback.window.dispatchEvent(paste({ "text/plain": "<svg/>" }));
      await vi.advanceTimersByTimeAsync(1100);
      expect(seenAfter).toEqual(["key:V:shift", "paste:<svg/>"]);

      // Case 2: Cmd+Shift+V without a browser event, immediately followed by plain Cmd+V with
      // outside text before the 1 s fallback fires. Outside text is kept, and Shift+V still
      // delivers via fallback at 1 s.
      const beforeFallback = open(id);
      const seenBefore: string[] = [];
      beforeFallback.window.addEventListener("keydown", (event) => {
        const key = event as KeyboardEvent;
        seenBefore.push(`key:${key.key}:${key.shiftKey ? "shift" : "plain"}`);
      });
      beforeFallback.window.addEventListener("paste", (event) =>
        seenBefore.push(
          `paste:${(event as ReturnType<typeof paste>).clipboardData.getData("text/plain")}`,
        ),
      );
      beforeFallback.window.dispatchEvent(keyEvent("V", "KeyV", { shiftKey: true }));
      beforeFallback.window.dispatchEvent(keyEvent("v", "KeyV"));
      await vi.advanceTimersByTimeAsync(20);
      beforeFallback.window.dispatchEvent(paste({ "text/plain": "<svg/>" }));
      await vi.advanceTimersByTimeAsync(1100);
      expect(seenBefore).toEqual(["paste:<svg/>", "key:V:shift"]);
    }
  });
});

it("pairs staggered Cmd+V presses (0 and 200 ms) with delayed pastes (300 and 320 ms) in order", async () => {
  await withFakeTimers(async () => {
    for (const id of ["effectcraft", "filmcraft"]) {
      const editor = open(id);
      const seen: string[] = [];
      editor.window.addEventListener("keydown", (event) =>
        seen.push(`key:${(event as KeyboardEvent).key}`),
      );
      editor.window.addEventListener("paste", (event) =>
        seen.push(
          `paste:${(event as ReturnType<typeof paste>).clipboardData.getData("text/plain")}`,
        ),
      );

      // Press 1 at 0 ms, Press 2 at 200 ms, paste A at 300 ms, paste B at 320 ms.
      editor.window.dispatchEvent(keyEvent("v", "KeyV"));
      await vi.advanceTimersByTimeAsync(200);
      editor.window.dispatchEvent(keyEvent("v", "KeyV"));
      await vi.advanceTimersByTimeAsync(100);
      editor.window.dispatchEvent(paste({ "text/plain": "A" }));
      await vi.advanceTimersByTimeAsync(20);
      editor.window.dispatchEvent(paste({ "text/plain": "B" }));
      await vi.advanceTimersByTimeAsync(1100);

      expect(seen).toEqual(["paste:A", "paste:B"]);
    }
  });
});

it("delivers exactly one event when focus changes between keydown and clipboard event", async () => {
  await withFakeTimers(async () => {
    for (const id of ["effectcraft", "filmcraft"]) {
      for (const delay of [0, 50, 400]) {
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
          seen.push(
            `paste:${(event as ReturnType<typeof paste>).clipboardData.getData("text/plain")}`,
          ),
        );

        // Fast Enter then Cmd+V: activeElement was INPUT at keydown, moved to CANVAS before paste.
        const downFromInput = keyEvent("v", "KeyV");
        Object.defineProperty(downFromInput, "target", { value: input });
        editor.window.dispatchEvent(downFromInput);
        editor.setActiveElement(canvas);
        if (delay > 0) await vi.advanceTimersByTimeAsync(delay);
        editor.window.dispatchEvent(paste({ "text/plain": `${id}: 1 item` }));
        await vi.advanceTimersByTimeAsync(1100);

        // Reverse transition: CANVAS at keydown(V), moved to INPUT before paste -> paste to INPUT.
        editor.window.dispatchEvent(keyEvent("v", "KeyV"));
        editor.setActiveElement(input);
        if (delay > 0) await vi.advanceTimersByTimeAsync(delay);
        editor.window.dispatchEvent(paste({ "text/plain": `${id}: 1 item` }));
        await vi.advanceTimersByTimeAsync(1100);

        // Round-trip focus: CANVAS at keydown(V) -> INPUT -> back to CANVAS before paste -> 1 key.
        editor.setActiveElement(canvas);
        editor.window.dispatchEvent(keyEvent("v", "KeyV"));
        editor.setActiveElement(input);
        if (delay > 0) await vi.advanceTimersByTimeAsync(Math.floor(delay / 2));
        editor.setActiveElement(canvas);
        if (delay > 0) await vi.advanceTimersByTimeAsync(delay - Math.floor(delay / 2));
        editor.window.dispatchEvent(paste({ "text/plain": `${id}: 1 item` }));
        await vi.advanceTimersByTimeAsync(1100);

        // Focus moves CANVAS -> INPUT between keydown(C) and copy -> paired copy is still dropped.
        editor.setActiveElement(canvas);
        editor.window.dispatchEvent(keyEvent("c", "KeyC"));
        editor.setActiveElement(input);
        if (delay > 0) await vi.advanceTimersByTimeAsync(delay);
        editor.window.dispatchEvent(clipboardEvent("copy"));
        await vi.advanceTimersByTimeAsync(1100);

        expect(seen).toEqual([
          "key@canvas:v",
          `paste:${id}: 1 item`,
          "key@window:v",
          "key@window:c",
        ]);
      }
    }
  });
});

it("delivers Cmd+V at 1 s when no paste event follows on canvas, and nothing in a field", async () => {
  await withFakeTimers(async () => {
    for (const id of ["effectcraft", "filmcraft"]) {
      const editor = open(id);
      const seen: string[] = [];
      editor.window.addEventListener("keydown", (event) => {
        const key = event as KeyboardEvent;
        seen.push(`key:${key.key}:${key.shiftKey ? "shift" : "plain"}`);
      });
      editor.window.addEventListener("paste", () => seen.push("paste"));
      editor.window.dispatchEvent(keyEvent("v", "KeyV"));
      await vi.advanceTimersByTimeAsync(999);
      expect(seen).toEqual([]);
      await vi.advanceTimersByTimeAsync(1);
      expect(seen).toEqual(["key:v:plain"]);
      // After the 1 s cap, the entry is forgotten and a later menu paste passes straight through.
      editor.window.dispatchEvent(paste({ "text/plain": "menu" }));
      expect(seen).toEqual(["key:v:plain", "paste"]);

      // Open text field: no fallback keydown is ever sent onto the canvas.
      const fieldEditor = open(id, "copies", true, fakeElement("INPUT"));
      const fieldKeys: string[] = [];
      fieldEditor.window.addEventListener("keydown", (event) =>
        fieldKeys.push((event as KeyboardEvent).key),
      );
      fieldEditor.window.dispatchEvent(keyEvent("v", "KeyV"));
      await vi.advanceTimersByTimeAsync(1100);
      expect(fieldKeys).toEqual([]);
    }
  });
});

it("keeps two Cmd+V key presses separate before the first paste event", async () => {
  await withFakeTimers(async () => {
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
      await vi.advanceTimersByTimeAsync(50);
      editor.window.dispatchEvent(paste({ "text/plain": "first" }));
      editor.window.dispatchEvent(paste({ Files: "" }));
      await vi.advanceTimersByTimeAsync(1100);
      // First key press gets external text paste; second gets no paste event at all.
      editor.window.dispatchEvent(keyEvent("v", "KeyV"));
      editor.window.dispatchEvent(keyEvent("V", "KeyV", { shiftKey: true }));
      await vi.advanceTimersByTimeAsync(50);
      editor.window.dispatchEvent(paste({ "text/plain": "second" }));
      await vi.advanceTimersByTimeAsync(1100);
      // Neither key press gets a paste event: both are delivered in order.
      editor.window.dispatchEvent(keyEvent("v", "KeyV"));
      editor.window.dispatchEvent(keyEvent("V", "KeyV", { shiftKey: true }));
      await vi.advanceTimersByTimeAsync(1100);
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
});

it("delivers one paste per repeat FIFO when Cmd+V is held on canvas or in a text field", async () => {
  await withFakeTimers(async () => {
    for (const id of ["effectcraft", "filmcraft"]) {
      for (const delay of [0, 50, 400]) {
        // Canvas focus with editor's own copy: once per repeat via keydown, FIFO.
        const canvasEditor = open(id);
        await canvasEditor.clipboard.writeText("copied");
        const canvasSeen: string[] = [];
        canvasEditor.window.addEventListener("keydown", (event) => {
          canvasSeen.push(`key:${(event as KeyboardEvent).repeat}`);
        });
        canvasEditor.window.addEventListener("paste", () => canvasSeen.push("paste"));
        for (const repeat of [false, true, true]) {
          expect(canvasEditor.window.dispatchEvent(keyEvent("v", "KeyV", { repeat }))).toBe(true);
          if (delay > 0) await vi.advanceTimersByTimeAsync(delay);
          canvasEditor.window.dispatchEvent(paste({ "text/plain": "copied" }));
        }
        await vi.advanceTimersByTimeAsync(1100);
        expect(canvasSeen).toEqual(["key:false", "key:true", "key:true"]);

        // Open text field focus: once per repeat via browser paste, FIFO.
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
          if (delay > 0) await vi.advanceTimersByTimeAsync(delay);
          fieldEditor.window.dispatchEvent(paste({ "text/plain": "copied" }));
        }
        await vi.advanceTimersByTimeAsync(1100);
        expect(fieldSeen).toEqual(["paste:copied", "paste:copied", "paste:copied"]);
      }
    }
  });
});
