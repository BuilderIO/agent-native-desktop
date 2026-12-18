import type { LocalWebMod } from "../LocalWebManifest.ts";
import { editorDialog, editorStyle } from "./editorDialog.ts";

interface Span {
  start: number;
  end: number;
}
interface Position {
  lineNumber: number;
  column: number;
}
interface Snapshot {
  type: string;
  text: string;
  prepareRename: (offset: number) => { placeholder?: string; range?: Span };
  rename: (
    offset: number,
    name: string,
  ) => { edits?: { newText: string; range: Span }[]; refused?: string };
  rangeOf: (id: string) => Span | undefined;
  astAt: (offset: number) => string[];
}
interface Flow {
  link: {
    editor?: { snapshot: () => Snapshot | undefined };
    diagram?: { code: string; svg: SVGSVGElement };
  };
  model: {
    getValue: () => string;
    getPositionAt: (offset: number) => Position;
    getOffsetAt: (pos: Position) => number;
  };
  editor: {
    getModel: () => unknown;
    getPosition: () => Position | null;
    addAction: (action: {
      id: string;
      label: string;
      contextMenuGroupId: string;
      run: () => void;
    }) => void;
    executeEdits: (source: string, edits: { range: object; text: string }[]) => boolean;
    pushUndoStop: () => void;
    focus: () => void;
    saveViewState: () => unknown;
    restoreViewState: (view: unknown) => void;
    setSelection: (range: object) => void;
    revealRangeInCenterIfOutsideViewport: (range: object) => void;
    onDidChangeModelContent: (run: () => void) => { dispose: () => void };
  };
}
interface FlowWindow extends Window {
  anFlowchart?: Flow;
}
function rangeOf(model: Flow["model"], range: Span) {
  const start = model.getPositionAt(range.start),
    end = model.getPositionAt(range.end);
  return {
    startLineNumber: start.lineNumber,
    startColumn: start.column,
    endLineNumber: end.lineNumber,
    endColumn: end.column,
  };
}
function rename(win: FlowWindow, open: typeof editorDialog, range: typeof rangeOf) {
  const install = () => {
    if (!win.anFlowchart) return;
    const { link, model, editor } = win.anFlowchart;
    editor.addAction({
      id: "an.rename-node",
      label: "Rename node",
      contextMenuGroupId: "1_modification",
      run: () => {
        const pos = editor.getPosition();
        const doc = link.editor?.snapshot();
        const at = pos ? model.getOffsetAt(pos) : -1;
        const node = doc?.prepareRename(at);
        const id = node?.placeholder;
        if (
          !doc ||
          !id ||
          !node?.range ||
          editor.getModel() !== model ||
          !doc.type.startsWith("flowchart") ||
          !doc.astAt(node.range.start).some((k) => k.startsWith("n:"))
        ) {
          open("Rename node", "Place the cursor on a flowchart node ID in Code, then try again.");
          return;
        }
        const { dialog, content, action } = open(
          "Rename node",
          "Change the node ID and its references. Explicit labels stay the same.",
        );
        const input = document.createElement("input");
        input.value = id;
        input.setAttribute("aria-label", "New node ID");
        const status = document.createElement("pre");
        status.setAttribute("role", "status");
        content.append(input, status);
        const apply = action("Rename", () => {
          if (editor.getModel() !== model || model.getValue() !== doc.text) {
            dialog.close();
            return;
          }
          const result = doc.rename(at, input.value);
          if (!result.edits?.length || apply.disabled) return;
          editor.pushUndoStop();
          editor.executeEdits(
            "an.rename-node",
            result.edits.map((e) => ({ range: range(model, e.range), text: e.newText })),
          );
          editor.pushUndoStop();
          dialog.close();
          editor.focus();
        });
        function validate() {
          const name = input.value;
          const result = doc!.rename(at, name);
          apply.disabled = !result.edits?.length || id === name;
          const lines = doc!.text.split("\n");
          const preview = new Set<number>();
          for (const edit of result.edits ?? [])
            preview.add(model.getPositionAt(edit.range.start).lineNumber);
          status.textContent =
            name === id
              ? "Current ID: " + id
              : result.refused ||
                [
                  id + " → " + name + "   ·   " + result.edits?.length + " occurrences",
                  "",
                  ...[...preview].slice(0, 6).map((n) => n + "   " + lines[n - 1]!.trim()),
                ].join("\n");
        }
        input.oninput = validate;
        input.onkeydown = (e) => {
          if (e.key === "Enter" && !e.isComposing) {
            e.preventDefault();
            e.stopPropagation();
            apply.click();
          }
        };
        validate();
        input.focus();
        input.select();
      },
    });
  };
  win.addEventListener("an-flow-ready", install);
  install();
}

// Rendering can reorder SVG groups. The parser associates each individual edge with its own source span.
export function indexedEdges<T>(edges: readonly T[], span: (edge: T) => Span | undefined) {
  const rows = edges.map((edge) => ({ edge, range: span(edge) }));
  if (!rows.every((row): row is { edge: T; range: Span } => !!row.range)) return [];
  return rows.sort((a, b) => a.range.start - b.range.start || a.range.end - b.range.end);
}

function numberEdges(
  win: FlowWindow,
  open: typeof editorDialog,
  range: typeof rangeOf,
  index: typeof indexedEdges,
) {
  let stop: (() => void) | undefined;
  function start(flow: Flow) {
    stop?.();
    const { editor, model, link } = flow;
    const doc = link.editor?.snapshot(),
      diagram = link.diagram;
    if (
      !doc ||
      !diagram ||
      editor.getModel() !== model ||
      !doc.type.startsWith("flowchart") ||
      doc.text.replaceAll("\r\n", "\n") !== diagram.code.replaceAll("\r\n", "\n")
    ) {
      open("Number edges", "Open a valid flowchart in Code and wait for the preview to update.");
      return;
    }
    const edges = index([...diagram.svg.querySelectorAll<SVGGElement>("g.edge[data-ast]")], (el) =>
      doc.rangeOf(el.dataset.ast!),
    );
    const preview = diagram.svg.closest('[data-testid="diagram-context-menu-trigger"]');
    if (!edges.length || !preview || !diagram.svg.isConnected) {
      open("Number edges", "No flowchart edges could be matched to the source.");
      return;
    }
    const view = editor.saveViewState();
    const events = new AbortController();
    const layer = document.createElement("div");
    layer.className = "an-edges";
    layer.setAttribute("role", "group");
    layer.setAttribute("aria-label", "linkStyle indices");
    const finish = document.createElement("button");
    finish.textContent = "linkStyle   ·   Esc to exit";
    finish.onclick = () => stop?.();
    layer.append(finish);
    const labels = edges.map(({ edge, range: span }, i) => {
      const line = edge.querySelector<SVGPathElement>("path:not(.marker)");
      const button = document.createElement("button");
      button.textContent = String(i);
      button.title = "linkStyle " + i + "  ·  " + doc.text.slice(span.start, span.end);
      button.setAttribute("aria-label", button.title);
      button.onclick = () => {
        const target = range(model, span);
        editor.setSelection(target);
        editor.revealRangeInCenterIfOutsideViewport(target);
        editor.focus();
        for (const tag of labels)
          tag.button.setAttribute("aria-pressed", String(tag.button === button));
      };
      layer.append(button);
      return { button, line };
    });
    document.body.append(layer);
    function place() {
      if (!diagram!.svg.isConnected) {
        stop?.();
        return;
      }
      const box = preview!.getBoundingClientRect();
      finish.style.left = box.left + 14 + "px";
      finish.style.top = box.top + 58 + "px";
      for (const { line, button } of labels) {
        const matrix = line?.getScreenCTM();
        if (!line || !matrix) {
          button.hidden = true;
          continue;
        }
        const point = line.getPointAtLength(line.getTotalLength() * 0.35).matrixTransform(matrix);
        button.style.left = point.x + "px";
        button.style.top = point.y + "px";
        button.hidden =
          point.x < box.left || point.x > box.right || point.y < box.top || point.y > box.bottom;
      }
    }
    const observer = new MutationObserver(place);
    observer.observe(diagram.svg.parentElement!, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ["transform", "style", "viewBox"],
    });
    const changes = editor.onDidChangeModelContent(() => stop?.());
    stop = () => {
      stop = undefined;
      events.abort();
      changes.dispose();
      observer.disconnect();
      layer.remove();
      if (editor.getModel() === model && model.getValue() === doc.text)
        editor.restoreViewState(view);
    };
    document.addEventListener(
      "keydown",
      (e) => {
        if (e.key === "Escape") {
          e.preventDefault();
          e.stopPropagation();
          stop?.();
        }
      },
      { capture: true, signal: events.signal },
    );
    win.addEventListener("resize", place, { signal: events.signal });
    place();
  }
  document.addEventListener(
    "contextmenu",
    (e) => {
      const flow = win.anFlowchart;
      if (!flow || !(e.target as Element).closest('[data-testid="diagram-context-menu-trigger"]'))
        return;
      requestAnimationFrame(() => {
        const menu = document.querySelector('[data-slot="context-menu-content"]');
        if (!menu || menu.querySelector("[data-number-edges]")) return;
        const item = document.createElement("button");
        item.type = "button";
        item.dataset.numberEdges = "";
        item.className =
          menu.querySelector('[role="menuitem"]')?.className + " w-full hover:bg-accent";
        item.textContent = "Number edges";
        item.setAttribute("role", "menuitem");
        item.onclick = () => {
          menu.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
          start(flow);
        };
        menu.prepend(item);
      });
    },
    true,
  );
}

export const mods: readonly LocalWebMod[] = [
  {
    id: "rename-node",
    name: "Rename node",
    description: "Right-click a node ID in Code to rename its references without changing labels.",
    style: editorStyle,
    script: `(${rename})(window,${editorDialog},${rangeOf});`,
  },
  {
    id: "number-edges",
    name: "Number edges",
    description:
      "Right-click the preview to see linkStyle numbers. Pick one to jump to its source, then press Escape to return.",
    style:
      editorStyle +
      `
 .an-edges button {position:fixed;z-index:50;background:#bc1252;color:white;font:bold 14px/24px system-ui;border:2px solid white;box-shadow:0 2px 6px #0004;border-radius:20px;cursor:pointer;padding:0 6px;min-width:28px}
 .an-edges button:first-child {font:500 13px/26px system-ui;padding:0 12px;background:#172338}
 .an-edges button:not(:first-child){transform:translate(-50%,-50%)}
 .an-edges button:hover,.an-edges button[aria-pressed=true]{background:#1465cc;outline:3px solid #60a5fa80}
 `,
    script: `(${numberEdges})(window,${editorDialog},${rangeOf},${indexedEdges});`,
  },
];
