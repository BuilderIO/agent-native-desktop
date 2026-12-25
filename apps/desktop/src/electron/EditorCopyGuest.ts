type EditorCopyState = {
  copied: string | undefined;
};

// Editors write copied text through the async clipboard, which their frame may not use. The write
// fails quietly, so a cut followed by a paste swaps the words for whatever was copied before.
// The browser's copy command needs no permission and only works right after a click or key press.
function installEditorCopy(state: EditorCopyState) {
  const clipboard = navigator.clipboard;
  if (!clipboard) return;
  let pending: { contents: [type: string, text: string][]; copied: boolean } | null = null;
  const put = (event: ClipboardEvent, contents: [type: string, text: string][]) => {
    if (!event.clipboardData) return false;
    for (const [type, text] of contents) event.clipboardData.setData(type, text);
    event.preventDefault();
    return true;
  };
  // Register once before any other copy listener so execCommand("copy") is filled and stopped
  // before the editor or shortcut guard ever sees it.
  window.addEventListener(
    "copy",
    (event) => {
      if (!pending) return;
      if (put(event, pending.contents)) pending.copied = true;
      event.stopImmediatePropagation();
    },
    true,
  );
  const copy = (contents: [type: string, text: string][]) => {
    let copied = false;
    // The browser refuses the command while it is already handling a copy, so fill in that one.
    const current = window.event;
    if (current?.type === "copy" || current?.type === "cut")
      copied = put(current as ClipboardEvent, contents);
    else {
      pending = { contents, copied: false };
      try {
        document.execCommand("copy");
        copied = pending.copied;
      } finally {
        pending = null;
      }
    }
    if (!copied) throw new DOMException("Could not copy", "NotAllowedError");
    const text = contents.find(([type]) => type === "text/plain")?.[1];
    state.copied = text === undefined ? undefined : text.replaceAll("\r\n", "\n");
  };
  const write = clipboard.write.bind(clipboard);
  clipboard.writeText = async (text) => copy([["text/plain", text]]);
  clipboard.write = async (items) => {
    const types = items.flatMap((item) => item.types.map((type) => ({ item, type })));
    // The copy command can't carry a picture.
    if (types.some(({ type }) => !type.startsWith("text/"))) {
      await write(items);
      state.copied = undefined;
      return;
    }
    copy(
      await Promise.all(
        types.map(async ({ item, type }): Promise<[string, string]> => [
          type,
          await (await item.getType(type)).text(),
        ]),
      ),
    );
  };
}

type WordCraft = {
  uiInspect(): Promise<{ focused: boolean }>;
  execute(command: "edit.paste", args: object): Promise<unknown>;
};

// WordCraft's web build receives the browser's paste and then calls the clipboard empty: it only
// takes pictures from it. Its own command accepts text, so use that while its page has the cursor.
function installWordPaste() {
  const plain = (text: string) => text.replaceAll("\r\n", "\n");
  let copied: string | undefined;
  const writeText = navigator.clipboard.writeText;
  navigator.clipboard.writeText = (text) => {
    copied = plain(text);
    return writeText(text);
  };
  let shift = false;
  let resending = false;
  for (const type of ["keydown", "keyup"] as const)
    window.addEventListener(
      type,
      (event) => {
        shift = event.shiftKey;
      },
      true,
    );
  window.addEventListener(
    "paste",
    (event) => {
      const from = event.clipboardData;
      const text = from?.getData("text/plain");
      // Cmd+Shift+V pastes formatting, which WordCraft keeps itself.
      if (resending || !from || !text || shift) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      const data = new DataTransfer();
      for (const type of from.types)
        if (type.startsWith("text/")) data.setData(type, from.getData(type));
      const target = event.target ?? document;
      const paste = async () => {
        const app = (window as unknown as { wordcraft: WordCraft }).wordcraft;
        if (!(await app.uiInspect()).focused) throw new Error("A text field has the cursor");
        // Its own copy keeps the formatting that the browser's clipboard doesn't carry.
        const own = plain(text) === copied;
        const html = data.getData("text/html");
        const rtf = data.getData("text/rtf");
        await app.execute("edit.paste", {
          text,
          ...(own ? { privateClipboard: true } : { ...(html && { html }), ...(rtf && { rtf }) }),
        });
      };
      paste().catch(() => {
        resending = true;
        target.dispatchEvent(
          new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }),
        );
        resending = false;
      });
    },
    true,
  );
}

// Keeps shortcuts from an editor that also acts on the browser's own copy, cut or paste event. The
// event still comes.
function holdBackShortcuts(letters: string[], withShift: boolean) {
  window.addEventListener(
    "keydown",
    (event) => {
      if (!(event.metaKey || event.ctrlKey) || event.altKey) return;
      if (event.shiftKey && !withShift) return;
      // On a keyboard without Latin letters the editors go by the key's place, so do the same.
      const letter = /^[ -~]$/.test(event.key) ? event.key : event.code.replace("Key", "");
      if (!letters.includes(letter.toLowerCase())) return;
      event.stopImmediatePropagation();
    },
    true,
  );
}

// EffectCraft and FilmCraft turn browser copy, cut and paste events back into C/X/V shortcuts on
// the canvas (running each press twice when keydown also arrives), yet craft_ui swallows those
// browser clipboard events when a non-canvas panel stop (like Properties after editing a field)
// keeps keyboard focus. On macOS Desktop, Chromium routes unhandled Cmd+C/X/V through the main
// process Edit menu before the browser event returns to the page, so the clipboard event can arrive
// many milliseconds after keydown.
// Pick one event per key press by browser focus, independent of arrival delay:
// - Open text field: hold back keydown and let the browser copy, cut or paste event run.
// - Canvas focus:
//   - Cmd/Ctrl+C/X: let keydown through and drop its paired browser copy/cut event up to a 1 s cap
//     (dropping the entry immediately if the editor called preventDefault on keydown).
//   - Cmd/Ctrl+V (and Shift+V): hold keydown and wait up to 250 ms for the paste event. If paste
//     arrives in time, keep it for external plain text on plain Cmd/Ctrl+V (e.g. SVG from another
//     app), or suppress paste and resend keydown once for own copies, picture-only/empty clipboards
//     and Shift+V. If 250 ms elapses without paste, resend keydown once and drop one late paste
//     event up to the 1 s cap (preferring any newer waiting press over a resent entry so an earlier
//     eventless press such as Cmd+Shift+V never drops a following external paste).
function dedupeCraftClipboard(state: EditorCopyState) {
  const PASTE_FALLBACK_MS = 250;
  const LATE_CLIPBOARD_CAP_MS = 1000;
  const isTextField = (node: EventTarget | null | undefined) => {
    const el = node as { tagName?: string; isContentEditable?: boolean } | null | undefined;
    return !!el && (el.tagName === "INPUT" || el.tagName === "TEXTAREA" || !!el.isContentEditable);
  };
  const plain = (text: string) => text.replaceAll("\r\n", "\n");
  const suppressed: {
    type: "copy" | "cut";
    event: KeyboardEvent;
    timer: ReturnType<typeof setTimeout>;
  }[] = [];
  const heldPaste: {
    target: EventTarget;
    init: KeyboardEventInit;
    state: "waiting" | "resent";
    timer: ReturnType<typeof setTimeout>;
  }[] = [];
  let resending = false;
  const dropCancelled = () => {
    for (let index = suppressed.length - 1; index >= 0; index -= 1) {
      const entry = suppressed[index];
      if (!entry?.event.defaultPrevented) continue;
      clearTimeout(entry.timer);
      suppressed.splice(index, 1);
    }
  };
  const resend = (entry: { target: EventTarget; init: KeyboardEventInit }) => {
    const active = document.activeElement;
    const detached = "isConnected" in entry.target && !(entry.target as Node).isConnected;
    const target =
      detached || (isTextField(entry.target) && !isTextField(active))
        ? (active ?? window)
        : entry.target;
    resending = true;
    try {
      target.dispatchEvent(new KeyboardEvent("keydown", entry.init));
    } finally {
      resending = false;
    }
  };
  window.addEventListener(
    "keydown",
    (event) => {
      if (resending) return;
      if (!(event.metaKey || event.ctrlKey) || event.altKey) return;
      // On a keyboard without Latin letters the editors go by the key's place, so do the same.
      const letter = (
        /^[ -~]$/.test(event.key) ? event.key : event.code.replace("Key", "")
      ).toLowerCase();
      if (letter === "c" || letter === "x") {
        if (event.shiftKey) return;
        if (isTextField(document.activeElement)) {
          event.stopImmediatePropagation();
          return;
        }
        const entry: (typeof suppressed)[number] = {
          type: letter === "c" ? "copy" : "cut",
          event,
          // oxlint-disable-next-line effecttsgo/global-timers -- Runs in the editor page without an Effect runtime; clipboard event clears the timer.
          timer: setTimeout(() => {
            const index = suppressed.indexOf(entry);
            if (index >= 0) suppressed.splice(index, 1);
          }, LATE_CLIPBOARD_CAP_MS),
        };
        suppressed.push(entry);
        void Promise.resolve().then(dropCancelled);
        return;
      }
      if (letter !== "v") return;
      event.stopImmediatePropagation();
      const entry: (typeof heldPaste)[number] = {
        target: event.target ?? window,
        init: {
          key: event.key,
          code: event.code,
          ctrlKey: event.ctrlKey,
          metaKey: event.metaKey,
          shiftKey: event.shiftKey,
          altKey: event.altKey,
          repeat: event.repeat,
          bubbles: true,
          cancelable: true,
        },
        state: "waiting",
        // oxlint-disable-next-line effecttsgo/global-timers -- Runs in the editor page without an Effect runtime; paste clears the timer.
        timer: setTimeout(() => {
          const index = heldPaste.indexOf(entry);
          if (index < 0 || entry.state !== "waiting") return;
          if (isTextField(document.activeElement)) {
            heldPaste.splice(index, 1);
            return;
          }
          entry.state = "resent";
          // oxlint-disable-next-line effecttsgo/global-timers -- Runs in the editor page without an Effect runtime; late paste clears the cap timer.
          entry.timer = setTimeout(() => {
            const capIndex = heldPaste.indexOf(entry);
            if (capIndex >= 0) heldPaste.splice(capIndex, 1);
          }, LATE_CLIPBOARD_CAP_MS - PASTE_FALLBACK_MS);
          resend(entry);
        }, PASTE_FALLBACK_MS),
      };
      heldPaste.push(entry);
    },
    true,
  );
  for (const type of ["copy", "cut"] as const)
    window.addEventListener(
      type,
      (event) => {
        dropCancelled();
        const index = suppressed.findIndex((entry) => entry.type === type);
        if (index < 0) {
          if (isTextField(document.activeElement)) state.copied = undefined;
          return;
        }
        const [entry] = suppressed.splice(index, 1);
        if (entry) clearTimeout(entry.timer);
        event.stopImmediatePropagation();
      },
      true,
    );
  window.addEventListener(
    "paste",
    (event) => {
      const from = event.clipboardData;
      const text = from?.getData("text/plain") || from?.getData("text") || "";
      const inField = isTextField(document.activeElement);
      const isExternal = !inField && !!text && plain(text) !== state.copied;
      let index = -1;
      // Prefer a waiting plain Cmd+V when external text arrives so an earlier Shift+V without a
      // browser paste event never steals the external text. Always prefer any waiting press over
      // a resent entry so an earlier eventless fallback never eats a newer press's paste event.
      if (isExternal)
        index = heldPaste.findIndex((entry) => entry.state === "waiting" && !entry.init.shiftKey);
      if (index < 0) index = heldPaste.findIndex((entry) => entry.state === "waiting");
      if (index < 0) index = heldPaste.findIndex((entry) => entry.state === "resent");
      if (index < 0) return;
      const [entry] = heldPaste.splice(index, 1);
      if (!entry) return;
      clearTimeout(entry.timer);
      if (entry.state === "resent") {
        event.stopImmediatePropagation();
        return;
      }
      if (inField) return;
      if (isExternal && !entry.init.shiftKey) return;
      event.stopImmediatePropagation();
      resend(entry);
    },
    true,
  );
}

export function editorCopyScript(id: string) {
  // The frames of these two may use the clipboard themselves.
  if (id === "figcraft" || id === "excalidraw") return "";
  const run = (install: (...args: never[]) => void, ...args: unknown[]) =>
    `(${install.toString()})(${args.map((arg) => JSON.stringify(arg)).join()});`;
  const runWithState = (install: (state: EditorCopyState) => void) =>
    `(${install.toString()})(state);`;
  const own: Record<string, string> = {
    // Its Paste shortcut looks for a picture first, which stops its web build for good.
    notecraft: run(holdBackShortcuts, ["v"], true),
    // Its own shortcut would only add "the clipboard is empty".
    wordcraft: run(installWordPaste) + run(holdBackShortcuts, ["v"], false),
    // It cuts and pastes for the key press and again for the event. The second cut finds nothing and
    // empties the clipboard, and its own copy arrives twice or next to other text.
    deckcraft: run(holdBackShortcuts, ["c", "x", "v"], false),
    effectcraft: runWithState(dedupeCraftClipboard),
    filmcraft: runWithState(dedupeCraftClipboard),
  };
  return `<script>(()=>{const state={copied:undefined};${runWithState(installEditorCopy)}${own[id] ?? ""}})();</script>`;
}
