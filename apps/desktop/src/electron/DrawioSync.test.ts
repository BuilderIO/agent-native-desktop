// oxlint-disable effecttsgo/node-builtin-import -- Runs the page script in an isolated context.
import * as NodeVM from "node:vm";
import { expect, it, vi } from "vite-plus/test";
import { drawioSyncPage } from "./DrawioSync.ts";

const diagram = (mark?: string) =>
  "<mxfile" + (mark ? ' agentNativeEdit="' + mark + '"' : "") + "><diagram/></mxfile>";

function page() {
  const ask = vi.fn();
  const EditorUi = { prototype: { handleFileChange: ask as (...args: unknown[]) => void } };
  const mxUtils = {
    parseXml: (xml: string) => ({
      documentElement: {
        nodeName: xml.startsWith("<mxfile") ? "mxfile" : "parsererror",
        getAttribute: () => /agentNativeEdit="([^"]*)"/.exec(xml)?.[1] ?? null,
        getElementsByTagName: () => (xml.includes("<diagram") ? [1] : []),
      },
    }),
  };
  const run = () =>
    NodeVM.runInNewContext("(" + drawioSyncPage.toString() + ")()", { EditorUi, mxUtils });
  return { ask, EditorUi, run };
}

function open(next: string, options: { modified?: boolean; dialog?: object; data?: string } = {}) {
  const { ask, EditorUi, run } = page();
  expect(run()).toBe(true);
  const latest = { data: next, stat: { mtimeMs: 2 }, getShadowPages: () => [] };
  const file = {
    data: options.data ?? diagram(),
    stat: { mtimeMs: 1 },
    isModified: () => !!options.modified,
    setModified: vi.fn(),
    setShadowPages: vi.fn(),
    getLatestVersion: (done: (value: object) => void) => done(latest),
  };
  const ui = {
    dialog: options.dialog,
    editor: { graph: { isEditing: () => false }, setStatus: vi.fn() },
    getCurrentFile: () => file,
    replaceFileData: vi.fn(),
    updateDocumentTitle: vi.fn(),
  };
  EditorUi.prototype.handleFileChange.call(ui, { mtimeMs: 2 }, { mtimeMs: 1 }, file);
  return { ask, file, ui };
}

it("applies a new chat edit to a window with no unsaved work", () => {
  const { ask, file, ui } = open(diagram("1"));
  expect(ui.replaceFileData).toHaveBeenCalledWith(diagram("1"));
  expect(file.setModified).toHaveBeenCalledWith(false);
  expect(file.stat).toEqual({ mtimeMs: 2 });
  expect(ask).not.toHaveBeenCalled();
});

it.each([
  ["unsaved work", diagram("1"), { modified: true }],
  ["an open dialog", diagram("1"), { dialog: {} }],
  ["a change the chat did not mark", diagram(), {}],
  ["an old chat mark", diagram("1"), { data: diagram("1") }],
  ["a file that does not parse", '<mxf agentNativeEdit="1">', {}],
])("leaves draw.io to ask when there is %s", (_, next, options) => {
  const { ask, ui } = open(next, options);
  expect(ui.replaceFileData).not.toHaveBeenCalled();
  expect(ask).toHaveBeenCalledOnce();
});

it("waits until draw.io has loaded", () => {
  const { EditorUi, run } = page();
  EditorUi.prototype.handleFileChange = undefined as never;
  expect(run()).toBe(false);
});
