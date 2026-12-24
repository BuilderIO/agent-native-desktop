// Editors write copied text through the async clipboard, which their frame may not use. The write
// fails quietly, so a cut followed by a paste swaps the words for whatever was copied before.
// The browser's copy command needs no permission and only works right after a click or key press.
function installEditorCopy() {
  const clipboard = navigator.clipboard;
  if (!clipboard) return;
  const copy = (contents: [type: string, text: string][]) => {
    const put = (event: ClipboardEvent) => {
      for (const [type, text] of contents) event.clipboardData?.setData(type, text);
      event.preventDefault();
      event.stopImmediatePropagation();
    };
    window.addEventListener("copy", put, true);
    const copied = document.execCommand("copy");
    window.removeEventListener("copy", put, true);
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

export const editorCopyScript = `<script>(${installEditorCopy.toString()})();</script>`;
