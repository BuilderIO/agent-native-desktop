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
        // Its own shortcut would only add "the clipboard is empty".
        const command = (event.metaKey || event.ctrlKey) && !event.altKey && !shift;
        if (command && event.key.toLowerCase() === "v") event.stopImmediatePropagation();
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

// DeckCraft cuts and pastes for the key press and again for the browser's cut or paste. The second cut
// finds nothing and empties the clipboard, and its own copy arrives twice or next to other text. The
// browser's events alone do all of it.
function installSingleClipboard() {
  window.addEventListener(
    "keydown",
    (event) => {
      const command = (event.metaKey || event.ctrlKey) && !event.altKey && !event.shiftKey;
      if (command && ["c", "x", "v"].includes(event.key.toLowerCase()))
        event.stopImmediatePropagation();
    },
    true,
  );
}

export function editorCopyScript(id: string) {
  // The frames of these two may use the clipboard themselves.
  if (id === "figcraft" || id === "excalidraw") return "";
  const installs = [installEditorCopy];
  if (id === "wordcraft") installs.push(installWordPaste);
  if (id === "deckcraft") installs.push(installSingleClipboard);
  return `<script>${installs.map((install) => `(${install.toString()})();`).join("")}</script>`;
}
