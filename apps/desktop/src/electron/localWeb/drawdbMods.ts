import type { LocalWebMod } from "../LocalWebManifest.ts";
import { editorDialog, editorStyle } from "./editorDialog.ts";

type Id = string | number;
interface Field {
  id: Id;
  name: string;
  primary?: boolean;
  unique?: boolean;
}
interface Table {
  id: Id;
  name: string;
  fields: Field[];
  indices?: { fields: string[] }[];
  uniqueConstraints?: { fields: string[] }[];
}
interface Pair {
  startFieldId: Id;
  endFieldId: Id;
}
interface Diagram {
  tables: Table[];
  relationships: (Partial<Pair> & { startTableId: Id; endTableId: Id; fields?: Pair[] })[];
  database: string;
}
interface Key {
  child: Table;
  parent: Table;
  columns: string[];
  references: string[];
}

export function diagramKeys(diagram: Diagram) {
  const tables = new Map(diagram.tables.map((t) => [t.id, t]));
  const keys: Key[] = [];
  for (const r of diagram.relationships) {
    const child = tables.get(r.startTableId),
      parent = tables.get(r.endTableId);
    if (!child || !parent) continue;
    const pairs = r.fields?.length ? r.fields : [r];
    const columns: string[] = [],
      references: string[] = [];
    for (const p of pairs) {
      const from = child.fields.find((f) => f.id === p.startFieldId);
      const to = parent.fields.find((f) => f.id === p.endFieldId);
      if (!from || !to) break;
      columns.push(from.name);
      references.push(to.name);
    }
    if (columns.length === pairs.length) keys.push({ child, parent, columns, references });
  }
  return keys;
}

export function missingIndexes(keys: Key[]) {
  return keys.filter(({ child, columns }) => {
    const indexes = [
      child.fields.filter((f) => f.primary).map((f) => f.name),
      ...child.fields.filter((f) => f.unique).map((f) => [f.name]),
      ...(child.indices ?? []).map((i) => i.fields),
      ...(child.uniqueConstraints ?? []).map((i) => i.fields),
    ];
    return !indexes.some((fields) => columns.every((column, i) => fields[i] === column));
  });
}

export function joinOptions(keys: Key[], from: Table, to: Table, database: string) {
  if (from === to) return [];
  const quote = (name: string) => {
    if (database === "transactsql") return "[" + name.replaceAll("]", "]]") + "]";
    const q = database === "mysql" || database === "mariadb" ? "\u0060" : '"';
    return q + name.replaceAll(q, q + q) + q;
  };
  // Breadth first from the destination. Walk only decreasing distances, including parallel keys.
  const adjacent = new Map<Table, { next: Table; sql: string }[]>();
  for (const { child, parent, columns, references } of keys) {
    const condition = columns
      .map(
        (c, i) =>
          quote(child.name) +
          "." +
          quote(c) +
          " = " +
          quote(parent.name) +
          "." +
          quote(references[i]!),
      )
      .join(" AND ");
    for (const [table, next] of [
      [child, parent],
      [parent, child],
    ] as const) {
      const edges = adjacent.get(table) ?? [];
      edges.push({ next, sql: "JOIN " + quote(next.name) + "\n  ON " + condition });
      adjacent.set(table, edges);
    }
  }
  const distance = new Map([[to, 0]]),
    queue = [to];
  for (const table of queue) {
    for (const { next } of adjacent.get(table) ?? []) {
      if (distance.has(next)) continue;
      distance.set(next, distance.get(table)! + 1);
      queue.push(next);
    }
  }
  const result: string[] = [];
  if (!distance.has(from)) return result;
  const paths = [{ table: from, sql: "FROM " + quote(from.name) }];
  while (paths.length && result.length < 20) {
    const { table, sql } = paths.pop()!;
    if (table === to) result.push(sql);
    else
      for (const edge of adjacent.get(table) ?? []) {
        if (distance.get(edge.next) === distance.get(table)! - 1)
          paths.push({ table: edge.next, sql: sql + "\n" + edge.sql });
      }
  }
  return result;
}

interface DrawWindow extends Window {
  anDiagram: Diagram;
  anSelection: {
    selectedElement: { element: number; id: Id };
    bulkSelectedElements: { type: number; id: Id }[];
  };
}
function openDraw(
  win: DrawWindow,
  join: boolean,
  open: typeof editorDialog,
  read: typeof diagramKeys,
  missing: typeof missingIndexes,
  options: typeof joinOptions,
) {
  const diagram = win.anDiagram;
  const keys = read(diagram);
  if (!join) {
    const gaps = missing(keys);
    const { content } = open(
      "Find unindexed keys",
      gaps.length + " of " + keys.length + " foreign keys lack a matching index prefix.",
    );
    for (const { child, columns, parent } of gaps) {
      const item = document.createElement("pre");
      item.textContent = child.name + " (" + columns.join(", ") + ")\nReferences " + parent.name;
      content.append(item);
    }
    if (!gaps.length)
      content.textContent = keys.length
        ? "All keys are covered in column order."
        : "No foreign keys to check.";
    return;
  }
  const { selectedElement, bulkSelectedElements } = win.anSelection;
  const selected = bulkSelectedElements.filter((x) => x.type === 1).map((x) => x.id);
  if (selectedElement.element === 1) selected.push(selectedElement.id);
  const tables = diagram.tables;
  const chosen = [...new Set(selected)]
    .map((id) => tables.findIndex((t) => t.id === id))
    .filter((i) => i >= 0);
  const { dialog, content, action } = open(
    "Copy join",
    "Choose two tables to preview the shortest foreign key path.",
  );
  if (tables.length < 2) {
    content.textContent = "Add at least two tables to the diagram.";
    return;
  }
  const pair = document.createElement("div");
  pair.className = "pair";
  function select(label: string, index: number) {
    const el = document.createElement("select");
    el.setAttribute("aria-label", label);
    for (const table of tables) el.add(new Option(table.name));
    el.selectedIndex = index;
    el.onchange = refresh;
    return el;
  }
  const start = select("From table", chosen[0] ?? 0);
  const end = select("To table", chosen[1] ?? -1);
  if (end.selectedIndex < 0) end.add(new Option("Choose table", "", true, true), 0);
  pair.append(start, "→", end);
  const routes = document.createElement("div"),
    preview = document.createElement("pre");
  content.append(pair, routes, preview);
  const copy = action("Copy SQL", async () => {
    try {
      await navigator.clipboard.writeText(preview.textContent ?? "");
      dialog.close();
    } catch {
      const range = document.createRange();
      range.selectNodeContents(preview);
      getSelection()?.removeAllRanges();
      getSelection()?.addRange(range);
      copy.textContent = "Press Ctrl or ⌘ + C";
    }
  });
  function refresh() {
    routes.replaceChildren();
    copy.disabled = true;
    const from = tables[start.selectedIndex],
      to = tables[end.selectedIndex - (chosen[1] === undefined ? 1 : 0)];
    if (!from || !to || from === to) {
      preview.textContent = "Choose two different tables.";
      return;
    }
    const choices = options(keys, from, to, diagram.database);
    function show(sql: string) {
      preview.textContent = sql;
      copy.disabled = false;
    }
    if (choices.length === 1) show(choices[0]!);
    else if (!choices.length) preview.textContent = "No foreign key path connects these tables.";
    else {
      preview.textContent = "Several shortest paths match. Choose one to copy.";
      const path = document.createElement("select");
      path.style.marginTop = "12px";
      path.setAttribute("aria-label", "Join path");
      path.add(new Option("Choose a path", ""));
      choices.forEach((sql, i) =>
        path.add(new Option(sql.split("\n").slice(1).join(" "), String(i))),
      );
      path.onchange = () => {
        if (path.value === "") refresh();
        else show(choices[Number(path.value)]!);
      };
      routes.append(path);
    }
  }
  refresh();
}

export const mods: readonly LocalWebMod[] = [
  {
    id: "copy-join",
    name: "Copy join",
    description:
      "Select two tables and choose Edit > Copy join to preview SQL through their foreign keys.",
  },
  {
    id: "find-unindexed-keys",
    name: "Find unindexed keys",
    description:
      "Open Problems to find foreign keys missing an index that starts with the same columns in order.",
  },
].map((mod, i) => ({
  ...mod,
  style: editorStyle,
  script: `window.${i === 0 ? "anJoin" : "anKeys"}=()=>(${openDraw})(window,${i === 0},${editorDialog},${diagramKeys},${missingIndexes},${joinOptions});`,
}));

// Only the built-in scripts can run here. The open document may have autosave disabled.
export function updateDrawMods(active: readonly LocalWebMod[]) {
  return `delete window.anJoin; delete window.anKeys;
    ${active.map((mod) => mod.script).join("\n")}
    document.querySelectorAll('link[href^="/__local-web/"], #an-draw-style').forEach(el => el.remove());
    if (window.anJoin || window.anKeys) {
      const style = document.createElement("style");
      style.id = "an-draw-style";
      style.textContent = ${JSON.stringify(editorStyle)};
      document.head.append(style);
    }
    window.dispatchEvent(new Event("an-draw-mods"));`;
}
