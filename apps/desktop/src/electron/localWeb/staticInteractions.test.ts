// @effect-diagnostics nodeBuiltinImport:off -- Run the actual mod scripts with isolated editor state.
import * as NodeVM from "node:vm";
import { expect, it, vi } from "vite-plus/test";
import {
  mods as drawdb,
  updateDrawMods,
} from "../../../../../agent-native/upstream/packages/mods/desktop/localWeb/drawdbMods.ts";
import { mods as mermaid } from "../../../../../agent-native/upstream/packages/mods/desktop/localWeb/mermaidMods.ts";
import { mods as stackedit } from "../../../../../agent-native/upstream/packages/mods/desktop/localWeb/stackeditMods.ts";

function page() {
  const doc = document.implementation.createHTMLDocument();
  const create = doc.createElement.bind(doc);
  const factory: { createElement(tag: string): HTMLElement } = doc;
  vi.spyOn(factory, "createElement").mockImplementation((tag: string) => {
    const element = create(tag);
    if (element instanceof HTMLDialogElement) {
      element.showModal = () => {
        element.open = true;
      };
      element.close = () => element.remove();
    }
    return element;
  });
  return doc;
}

it("updates drawDB commands without replacing the open diagram or its selection", () => {
  const doc = page();
  const diagram = { tables: [{ name: "unsaved" }] };
  const selection = { selectedElement: { id: 1 } };
  const guest = Object.assign(new EventTarget(), {
    anDiagram: diagram,
    anSelection: selection,
  });
  const update = (active: typeof drawdb) =>
    NodeVM.runInNewContext(updateDrawMods(active), { window: guest, document: doc, Event });
  update(drawdb);
  expect(guest).toMatchObject({ anJoin: expect.any(Function), anKeys: expect.any(Function) });
  update(drawdb.slice(1));
  expect(guest).not.toHaveProperty("anJoin");
  expect(guest).toHaveProperty("anKeys");
  update([]);
  expect(guest).not.toHaveProperty("anKeys");
  expect(guest.anDiagram).toBe(diagram);
  expect(guest.anSelection).toBe(selection);
});

it("uses rendered destinations and jumps to the broken fragment in Markdown", () => {
  const doc = page();
  const preview = doc.createElement("div");
  preview.innerHTML =
    '<a href="#gone">Old</a><a href="#a%20b">New</a><i id="a b"></i><a href="https://example.com/#missing">External</a>';
  doc.body.append(preview);
  const setSelection = vi.fn();
  const editor = {
    getContent: () => "[Old](#gone) [New](#a%20b)",
    focus: vi.fn(),
    setSelection,
    selectionMgr: { updateCursorCoordinates: vi.fn() },
  };
  NodeVM.runInNewContext(stackedit[1]!.script!, {
    document: doc,
    window: { anMarkdown: { previewElt: preview, getEditorOffset: () => 0, clEditor: editor } },
  });
  doc.dispatchEvent(new KeyboardEvent("keydown", { ctrlKey: true, altKey: true, code: "KeyK" }));
  const results = doc.querySelectorAll<HTMLButtonElement>("button.result");
  expect(results).toHaveLength(1);
  expect(results[0]!.textContent).toContain("#gone");
  results[0]!.click();
  expect(setSelection).toHaveBeenCalledWith(6, 11);
});

it("renames only parsed references as one undoable edit and consumes Enter", () => {
  const doc = page();
  const text = "flowchart LR\nA[A] --> B --> A";
  const start = text.indexOf("A");
  const spans = [start, text.lastIndexOf("A")].map((start) => ({ start, end: start + 1 }));
  const snapshot = () => ({
    text,
    type: "flowchart",
    astAt: () => ["n:A"],
    prepareRename: () => ({ placeholder: "A", range: spans[0] }),
    rename: (_at: number, name: string) =>
      name === "B"
        ? { refused: "Already in use" }
        : { edits: spans.map((range) => ({ range, newText: name })) },
  });
  const model = {
    getOffsetAt: () => start,
    getValue: () => text,
    getPositionAt: (at: number) => ({ lineNumber: 2, column: at - start + 1 }),
  };
  const editor = {
    getModel: () => model,
    getPosition: () => ({ lineNumber: 2, column: 1 }),
    addAction: ({ run }: { run: () => void }) => run(),
    pushUndoStop: vi.fn(),
    executeEdits: vi.fn(),
    focus: vi.fn(),
  };
  NodeVM.runInNewContext(mermaid[0]!.script!, {
    document: doc,
    window: {
      addEventListener: vi.fn(),
      anFlowchart: { editor, model, link: { editor: { snapshot } } },
    },
  });
  const input = doc.querySelector("input")!;
  for (const value of ["B", "Source"]) {
    input.value = value;
    input.dispatchEvent(new Event("input"));
    expect(doc.querySelector<HTMLButtonElement>("footer button")!.disabled).toBe(value === "B");
  }
  const rows = doc.querySelectorAll(".an-line");
  expect(rows).toHaveLength(1);
  expect(rows[0]?.querySelector("code")?.textContent).toBe("Source[A] --> B --> Source");
  expect([...doc.querySelectorAll("mark")].map((mark) => mark.textContent)).toEqual([
    "Source",
    "Source",
  ]);
  expect(editor.executeEdits).not.toHaveBeenCalled();
  expect(
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", cancelable: true })),
  ).toBe(false);
  expect(editor.pushUndoStop).toHaveBeenCalledTimes(2);
  expect(editor.executeEdits).toHaveBeenCalledExactlyOnceWith(
    "an.rename-node",
    spans.map(({ start: at }) => ({
      text: "Source",
      range: {
        startLineNumber: 2,
        endLineNumber: 2,
        startColumn: at - start + 1,
        endColumn: at - start + 2,
      },
    })),
  );
});
