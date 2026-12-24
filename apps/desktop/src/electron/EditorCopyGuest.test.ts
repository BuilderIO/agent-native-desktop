import * as NodeVM from "node:vm";
import { expect, it, vi } from "vite-plus/test";
import { editorCopyScript } from "./EditorCopyGuest.ts";

function open(allowed = true) {
  const window = new EventTarget();
  const copied: Record<string, string>[] = [];
  const blocked = vi.fn(async (_items: unknown[]) => undefined);
  const clipboard = {
    writeText: async (_text: string) => undefined,
    write: blocked as (items: unknown[]) => Promise<void>,
  };
  const execCommand = () => {
    if (!allowed) return false;
    const data: Record<string, string> = {};
    window.dispatchEvent(
      Object.assign(new Event("copy", { cancelable: true }), {
        clipboardData: { setData: (type: string, text: string) => (data[type] = text) },
      }),
    );
    copied.push(data);
    return true;
  };
  NodeVM.runInNewContext(editorCopyScript.replace(/^<script>|<\/script>$/g, ""), {
    window,
    document: { execCommand },
    navigator: { clipboard },
    DOMException,
  });
  return { window, clipboard, copied, blocked };
}

const item = (contents: Record<string, string>) => ({
  types: Object.keys(contents),
  getType: async (type: string) => new Blob([contents[type]!], { type }),
});

it("puts copied text on the clipboard with the browser's copy command", async () => {
  const { window, clipboard, copied, blocked } = open();
  await clipboard.writeText("plain");
  await clipboard.write([item({ "text/html": "<b>bold</b>", "text/plain": "bold" })]);
  expect(copied).toEqual([
    { "text/plain": "plain" },
    { "text/html": "<b>bold</b>", "text/plain": "bold" },
  ]);
  // Later copies are the editor's own again.
  expect(window.dispatchEvent(new Event("copy", { cancelable: true }))).toBe(true);
  expect(blocked).not.toHaveBeenCalled();
});

it("tells the editor when nothing was copied, and leaves pictures to the browser", async () => {
  await expect(open(false).clipboard.writeText("plain")).rejects.toThrow("Could not copy");
  const { clipboard, copied, blocked } = open();
  const picture = [item({ "image/png": "" })];
  await clipboard.write(picture);
  expect(blocked).toHaveBeenCalledWith(picture);
  expect(copied).toEqual([]);
});
