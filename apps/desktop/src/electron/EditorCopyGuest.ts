// Editors write copied text through the async clipboard, which their frame may not use. The write
// fails quietly, so a cut followed by a paste swaps the words for whatever was copied before.
// The browser's copy command needs no permission and only works right after a click or key press.
function installEditorCopy() {
  const clipboard = navigator.clipboard;
  if (!clipboard) return;
  const copy = (contents: [type: string, text: string][]) => {
    let copied = false;
    const put = (event: ClipboardEvent) => {
      if (!event.clipboardData) return;
      for (const [type, text] of contents) event.clipboardData.setData(type, text);
      event.preventDefault();
      copied = true;
    };
    const ours = (event: ClipboardEvent) => {
      put(event);
      event.stopImmediatePropagation();
    };
    // The browser refuses the command while it is already handling a copy, so fill in that one.
    const current = window.event;
    if (current?.type === "copy" || current?.type === "cut") put(current as ClipboardEvent);
    else {
      window.addEventListener("copy", ours, true);
      document.execCommand("copy");
      window.removeEventListener("copy", ours, true);
    }
    if (!copied) throw new DOMException("Could not copy", "NotAllowedError");
  };
  const write = clipboard.write.bind(clipboard);
  clipboard.writeText = async (text) => copy([["text/plain", text]]);
  clipboard.write = async (items) => {
    const types = items.flatMap((item) => item.types.map((type) => ({ item, type })));
    // The copy command can't carry a picture.
    if (types.some(({ type }) => !type.startsWith("text/"))) return write(items);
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
// event still comes. With `resendWithoutText`, each held key press is resent in the next task
// unless a paste event with text arrives for it first (for editors whose web build ignores
// textless pastes).
function holdBackShortcuts(letters: string[], withShift: boolean, resendWithoutText = false) {
  const held: {
    target: EventTarget;
    init: KeyboardEventInit;
    timer: ReturnType<typeof setTimeout>;
  }[] = [];
  let resending = false;
  const resend = (entry: { target: EventTarget; init: KeyboardEventInit }) => {
    resending = true;
    try {
      entry.target.dispatchEvent(new KeyboardEvent("keydown", entry.init));
    } finally {
      resending = false;
    }
  };
  window.addEventListener(
    "keydown",
    (event) => {
      if (resending) return;
      if (!(event.metaKey || event.ctrlKey) || event.altKey) return;
      if (event.shiftKey && !withShift) return;
      // On a keyboard without Latin letters the editors go by the key's place, so do the same.
      const letter = /^[ -~]$/.test(event.key) ? event.key : event.code.replace("Key", "");
      if (!letters.includes(letter.toLowerCase())) return;
      event.stopImmediatePropagation();
      if (!resendWithoutText) return;
      const entry: (typeof held)[number] = {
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
        // oxlint-disable-next-line effecttsgo/global-timers -- Runs in the editor page without an Effect runtime; paste clears the timer.
        timer: setTimeout(() => {
          const index = held.indexOf(entry);
          if (index < 0) return;
          held.splice(index, 1);
          resend(entry);
        }, 0),
      };
      held.push(entry);
    },
    true,
  );
  if (!resendWithoutText) return;
  window.addEventListener(
    "paste",
    (event) => {
      const entry = held.shift();
      if (!entry) return;
      clearTimeout(entry.timer);
      const from = event.clipboardData;
      if (from?.getData("text/plain") || from?.getData("text")) return;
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
  const own: Record<string, string> = {
    // Its Paste shortcut looks for a picture first, which stops its web build for good.
    notecraft: run(holdBackShortcuts, ["v"], true),
    // Its own shortcut would only add "the clipboard is empty".
    wordcraft: run(installWordPaste) + run(holdBackShortcuts, ["v"], false),
    // It cuts and pastes for the key press and again for the event. The second cut finds nothing and
    // empties the clipboard, and its own copy arrives twice or next to other text.
    deckcraft: run(holdBackShortcuts, ["c", "x", "v"], false),
    // Both turn the browser's copy, cut and paste events back into C/X/V shortcuts while still
    // handling the key presses, so one shortcut runs twice. Shift stays on C/X (other shortcuts)
    // and is held back on V unless no paste with text follows (e.g. a picture-only clipboard).
    effectcraft:
      run(holdBackShortcuts, ["c", "x"], false) + run(holdBackShortcuts, ["v"], true, true),
    filmcraft:
      run(holdBackShortcuts, ["c", "x"], false) + run(holdBackShortcuts, ["v"], true, true),
  };
  return `<script>${run(installEditorCopy)}${own[id] ?? ""}</script>`;
}
