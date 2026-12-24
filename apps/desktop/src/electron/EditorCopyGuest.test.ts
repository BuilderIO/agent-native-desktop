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

it("lets DeckCraft cut and paste once, for the browser's event and not for the key press too", () => {
  const { window } = open("deckcraft");
  const received: string[] = [];
  for (const type of ["keydown", "cut", "paste"])
    window.addEventListener(type, (event) => received.push((event as KeyboardEvent).key ?? type));
  const press = (key: string, shiftKey = false) =>
    window.dispatchEvent(Object.assign(new Event("keydown"), { key, metaKey: true, shiftKey }));
  press("x");
  window.dispatchEvent(clipboardEvent("cut"));
  press("v");
  window.dispatchEvent(paste({ "text/plain": "one" }));
  press("b");
  press("V", true);
  expect(received).toEqual(["cut", "paste", "b", "V"]);
});
