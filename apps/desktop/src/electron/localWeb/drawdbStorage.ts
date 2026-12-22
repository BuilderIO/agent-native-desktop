// oxlint-disable effecttsgo/node-builtin-import -- Only open a legacy Chromium session when this app had one.
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import { createDrawDBTab, drawDBUrl } from "../LocalTab.ts";

type RecordData = {
  id?: number;
  diagramId?: string;
  templateId?: string;
  custom?: number;
  lastModified?: string | Date;
  importedDrawDBId?: number;
};

type Library = { diagrams: RecordData[]; templates: RecordData[] };

// Both databases allocate their own numeric primary keys. Route IDs can also collide when
// two copies of the same diagram were edited independently.
export function drawDBCopies(
  field: "diagramId" | "templateId",
  rows: RecordData[],
  incoming: RecordData[],
) {
  const ids = new Set(rows.map((row) => row[field]));
  const imported = new Set(rows.map((row) => row.importedDrawDBId));
  const copies = [];
  for (const { id, ...row } of incoming) {
    // A crash after commit but before marking the import must not create duplicates.
    if (id === undefined) throw new Error("Missing drawDB record ID.");
    if (imported.has(id)) continue;
    // oxlint-disable-next-line effecttsgo/crypto-random-uuid -- This runs inside the sandboxed editor.
    if (!row[field] || ids.has(row[field])) row[field] = crypto.randomUUID();
    ids.add(row[field]);
    // oxlint-disable-next-line effecttsgo/global-date -- Restore drawDB's IndexedDB date index after JSON transport.
    if (row.lastModified) row.lastModified = new Date(row.lastModified);
    copies.push({ ...row, importedDrawDBId: id });
  }
  return copies;
}

// Runs in an isolated world at each origin. Never create or upgrade the source database.
async function transfer(copies: typeof drawDBCopies, incoming?: Library) {
  if (!incoming && !(await indexedDB.databases()).some((db) => db.name === "drawDB")) return null;
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open("drawDB");
    request.onupgradeneeded = () => request.transaction?.abort();
    request.onerror = () => reject(request.error);
    request.onsuccess = () => resolve(request.result);
  });
  try {
    return await new Promise<Library>((resolve, reject) => {
      const result: Library = { diagrams: [], templates: [] };
      const stores = (["diagrams", "templates"] as const).filter(
        (name) => incoming || name === "diagrams" || db.objectStoreNames.contains(name),
      );
      const tx = db.transaction(stores, incoming ? "readwrite" : "readonly");
      tx.oncomplete = () => resolve(result);
      tx.onabort = () => reject(tx.error);
      for (const name of stores) {
        const store = tx.objectStore(name);
        const request = store.getAll();
        request.onsuccess = () => {
          const rows: RecordData[] = request.result;
          if (!incoming) {
            result[name] = name === "templates" ? rows.filter((row) => row.custom) : rows;
            return;
          }
          const field = name === "diagrams" ? "diagramId" : "templateId";
          for (const row of copies(field, rows, incoming[name])) store.add(row);
        };
      }
    });
  } finally {
    db.close();
  }
}

export async function importDrawDB(root: string, target: Electron.WebContents) {
  const legacy = await NodeFSP.lstat(NodePath.join(root, "IndexedDB")).catch(
    (error: NodeJS.ErrnoException) => {
      if (error.code !== "ENOENT") throw error;
      return undefined;
    },
  );
  if (!legacy?.isDirectory()) return false;
  const run = (contents: Electron.WebContents, code: string): Promise<unknown> =>
    contents.executeJavaScriptInIsolatedWorld(1004, [{ code }]);
  const marker = "an.drawdb.imported";
  if (await run(target, `localStorage.getItem("${marker}")`)) return false;

  // Serve an empty document locally. No remote page or script participates in the copy.
  const { view } = createDrawDBTab(root);
  const source = view.webContents;
  const protocol = source.session.protocol;
  protocol.handle(
    "https",
    () => new Response("<!doctype html>", { headers: { "Content-Type": "text/html" } }),
  );
  try {
    await source.loadURL(drawDBUrl);
    const library = await run(source, `(${transfer})(${drawDBCopies})`);
    if (library) {
      const data = JSON.stringify(JSON.stringify(library));
      await run(target, `(${transfer})(${drawDBCopies}, JSON.parse(${data}))`);
    }
    await run(target, `localStorage.setItem("${marker}", "1")`);
    return !!library;
  } finally {
    protocol.unhandle("https");
    view.webContents.close();
  }
}
