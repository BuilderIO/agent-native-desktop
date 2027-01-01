// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-fetch -- Exercise real private app folders, the token gateway and the page scripts in a disposable context.
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeVM from "node:vm";
import { expect, it } from "vite-plus/test";
import { packDrawDB } from "../../../scripts/pack-drawdb.ts";
import type { LocalWebMod } from "../LocalWebManifest.ts";
import { LOCAL_WEB_TOKEN_HEADER, startLocalWebGateway } from "../LocalWebGateway.ts";
import { createStaticEditor, editorFile } from "./staticRuntime.ts";
import { connectEditor, staticEditors } from "./staticEditors.ts";
import {
  diagramKeys,
  joinOptions,
  joinRoutes,
  missingIndexes,
  mods as drawdb,
} from "../../../../../agent-native/upstream/packages/mods/desktop/localWeb/drawdbMods.ts";
import { drawDBCopies } from "./drawdbStorage.ts";
import {
  indexedEdges,
  mods as mermaid,
} from "../../../../../agent-native/upstream/packages/mods/desktop/localWeb/mermaidMods.ts";
import {
  markdownTable,
  mods as stackedit,
} from "../../../../../agent-native/upstream/packages/mods/desktop/localWeb/stackeditMods.ts";

const tables = ["customers", 'order"s', "items", "regions"].map((name, id) => ({
  id,
  name,
  fields: ["id", "region", "customer"].map((name, id) => ({ name, id, primary: id === 0 })),
}));
const relationships = [
  {
    startTableId: 1,
    endTableId: 0,
    fields: [
      { startFieldId: 2, endFieldId: 0 },
      { startFieldId: 1, endFieldId: 1 },
    ],
  },
  { startTableId: 2, endTableId: 1, startFieldId: 2, endFieldId: 0 },
];
const diagram = { tables, relationships, database: "postgresql" };

it("quotes identifiers, preserves composite column order and joins in either direction", () => {
  const keys = diagramKeys(diagram);
  expect(joinOptions(keys, tables[0]!, tables[2]!, "postgresql")).toEqual([
    'FROM "customers"\nJOIN "order""s"\n  ON "order""s"."customer" = "customers"."id" AND "order""s"."region" = "customers"."region"\nJOIN "items"\n  ON "items"."customer" = "order""s"."id"',
  ]);
  expect(joinOptions(keys, tables[2]!, tables[0]!, "mysql")[0]).toContain("JOIN `customers`");
  expect(joinOptions(keys, tables[0]!, tables[3]!, "mysql")).toEqual([]);
});
it("returns every tied shortest path, including parallel foreign keys, without walking cycles", () => {
  const keys = diagramKeys({
    ...diagram,
    relationships: [
      ...relationships,
      { startTableId: 1, endTableId: 0, startFieldId: 1, endFieldId: 0 },
      { startTableId: 0, endTableId: 3, startFieldId: 1, endFieldId: 0 },
      { startTableId: 2, endTableId: 3, startFieldId: 1, endFieldId: 0 },
    ],
  });
  expect(new Set(joinOptions(keys, tables[0]!, tables[2]!, "postgresql")).size).toBe(3);
  expect(joinOptions(keys, tables[1]!, tables[2]!, "postgresql")).toHaveLength(1);
});
it("labels tied paths by their foreign keys so the choices are distinguishable", () => {
  const keys = diagramKeys({
    ...diagram,
    relationships: [
      ...relationships,
      { startTableId: 1, endTableId: 0, startFieldId: 1, endFieldId: 0 },
    ],
  });
  const labels = joinRoutes(keys, tables[0]!, tables[1]!, "postgresql").map((route) => route.label);
  expect(labels).toHaveLength(2);
  expect(new Set(labels).size).toBe(2);
});
it("checks ordered prefixes, primary keys, single-column uniqueness and composite unique indexes", () => {
  const [multi, single] = diagramKeys(diagram);
  const check = (fields: string[]) =>
    missingIndexes([{ ...multi!, child: { ...multi!.child, indices: [{ fields }] } }]);
  expect(check(["customer", "region", "id"])).toHaveLength(0);
  expect(check(["region", "customer"])).toHaveLength(1);
  expect(check(["id", "customer", "region"])).toHaveLength(1);
  expect(check(["customer"])).toHaveLength(1);
  expect(
    missingIndexes([
      {
        ...multi!,
        child: { ...multi!.child, uniqueConstraints: [{ fields: ["customer", "region"] }] },
      },
    ]),
  ).toHaveLength(0);
  expect(missingIndexes([{ ...single!, columns: ["id"] }])).toHaveLength(0);
  expect(
    missingIndexes([
      {
        ...single!,
        child: { ...single!.child, fields: [{ id: 2, name: "customer", unique: true }] },
      },
    ]),
  ).toHaveLength(0);
  expect(diagramKeys({ ...diagram, tables: [] })).toEqual([]);
});

it("converts spreadsheet quoting, escaped pipes, markup, line breaks and empty cells", () => {
  expect(markdownTable('Name\tNote\r\n"One | two"\t"First\n""second"""\r\n<abc>\t\r\n')).toBe(
    '| Name | Note |\n| --- | --- |\n| One \\| two | First<br>"second" |\n| &lt;abc&gt; |  |',
  );
  for (const input of ["abc", "a\tb", "a\tb\nc", 'a\tb\n"x\ty', "\t\n\ttext"])
    expect(markdownTable(input)).toBeUndefined();
});

it("orders parsed edges by source even when the renderer reorders a chain and refuses incomplete data", () => {
  const refs = new Map([
    ["A>B", { start: 10, end: 17 }],
    ["B>C", { start: 16, end: 23 }],
    ["C>A", { start: 24, end: 29 }],
  ]);
  const ordered = indexedEdges(["C>A", "B>C", "A>B"], (id) => refs.get(id));
  expect(ordered.map((e) => e.edge)).toEqual(["A>B", "B>C", "C>A"]);
  expect(indexedEdges(["A>B", "unknown"], (id) => refs.get(id))).toEqual([]);
});

it("navigates to the saved drawDB ID before populating a diagram that could autosave", () => {
  const editor = staticEditors[0];
  const restore = "re(`local`),i(e),Ke(`/editor/diagrams/${e.diagramId}`";
  const source = editor.hooks.map(([anchor]) => (anchor === restore ? "" : anchor)).join("\n");
  const bundle = connectEditor(editor, `(e=>{${restore},{replace:true})})\n/*${source}*/`);
  const events: string[] = [];
  const open = NodeVM.runInNewContext(bundle, {
    re: () => {},
    i: () => events.push("populate"),
    Ke: (path: string) => events.push(path),
  });
  open({ diagramId: "saved" });
  expect(events).toEqual(["/editor/diagrams/saved"]);
});

it("keeps both versions of a drawDB diagram and retries a committed import without duplicating it", () => {
  const local = { id: 1, diagramId: "shared", name: "B" };
  const legacy = [
    { id: 1, diagramId: "shared", name: "A", lastModified: "2026-01-01T00:00:00.000Z" },
    { id: 2, diagramId: "other", name: "Other" },
  ];
  const copies = drawDBCopies("diagramId", [local], legacy);
  expect(copies).toEqual([
    {
      diagramId: expect.any(String),
      name: "A",
      lastModified: expect.any(Date),
      importedDrawDBId: 1,
    },
    { diagramId: "other", name: "Other", importedDrawDBId: 2 },
  ]);
  expect(copies[0]?.diagramId).not.toBe(local.diagramId);
  expect(drawDBCopies("diagramId", [local, ...copies], legacy)).toEqual([]);
});

it.each([false, true])(
  "prevents partial StackEdit Markdown imports with mods enabled: %s",
  (enabled) => {
    const source = `switch(3){case 3:return i=t.sent,t.next=6,b.a.createFile(i);}
  this.clEditor=n.i(x.a)(e,e.parentNode,!0)`;
    const bundle = connectEditor(staticEditors[1], source, enabled);
    expect(bundle.includes("window.anMarkdown")).toBe(enabled);
    const run = (sent: string) =>
      NodeVM.runInNewContext(`(function(){var i; ${bundle}})()`, {
        t: { sent, stop: () => "stopped" },
        g: {
          a: {
            dispatch: (type: string, message: string) => {
              expect(type).toBe("notification/error");
              expect(message).toContain("250,000");
              warnings++;
            },
          },
        },
        b: { a: { createFile: (text: string) => text } },
      });
    let warnings = 0;
    const full = "x".repeat(249997) + "END";
    for (const input of [full.slice(1), full, full + "\n"]) expect(run(input)).toBe(input);
    expect(warnings).toBe(0);
    for (const input of ["x" + full, full + "x\n", full.slice(1) + "😀"])
      expect(run(input)).toBe("stopped");
    expect(warnings).toBe(3);
  },
);

it.each(staticEditors)(
  "keeps $name local with exact build hooks and independent, reversible mod choices",
  async (editor) => {
    await using root = await NodeFSP.mkdtempDisposable(NodePath.join(NodeOS.tmpdir(), "editor-"));
    const catalog: readonly LocalWebMod[] = {
      drawdb,
      mermaid,
      stackedit,
      chartdb: [],
      mazanoke: [],
    }[editor.id];
    const app = createStaticEditor(editor, root.path);
    const bundle = editor.hooks.map(([anchor]) => anchor).join("\n");
    if (editor.hooks.length > 0) {
      expect(() => connectEditor(editor, bundle + bundle)).toThrow("Unexpected editor build");
      expect(() => connectEditor(editor, "unknown release")).toThrow("Unexpected editor build");
      const file = NodePath.join(root.path, editor.bundle);
      await NodeFSP.mkdir(NodePath.dirname(file), { recursive: true });
      await NodeFSP.writeFile(file, bundle);
    }
    await NodeFSP.writeFile(NodePath.join(root.path, editor.page), "<html><head></head></html>");
    await NodeFSP.writeFile(NodePath.join(root.path, "sw.js"), "old service worker");
    await expect(app.setMod("unknown", true)).rejects.toThrow("Unknown mod");
    const masks = catalog.length > 0 ? [0, 1, 3, 2, 0] : [0];
    for (const mask of masks) {
      for (const [i, m] of catalog.entries()) await app.setMod(m.id, Boolean(mask & (1 << i)));
      const saved = await createStaticEditor(editor, root.path).mods();
      const active = catalog.filter((m, i) => saved[i]?.id === m.id && saved[i].enabled);
      const token = "fixture-launch";
      const gateway = await startLocalWebGateway({
        token,
        mods: () => active,
        staticFile: (path) => editorFile(editor, root.path, path, !!active.length),
      });
      try {
        const get = (path: string) =>
          fetch(gateway.origin + path, { headers: { [LOCAL_WEB_TOKEN_HEADER]: token } });
        expect((await fetch(gateway.origin + editor.path)).status).toBe(403);
        expect((await get("/sw.js")).status).toBe(404);
        expect((await get("/..%2Fmods.json")).status).toBe(404);
        const html = await (await get(editor.path)).text();
        expect(html).toContain("<html>");
        if (editor.hooks.length > 0) {
          const js = await (await get("/" + editor.bundle)).text();
          expect(js).toBe(
            !mask && editor.id === "mermaid" ? bundle : connectEditor(editor, bundle, !!mask),
          );
        }
        for (const [i, mod] of catalog.entries()) {
          const enabled = Boolean(mask & (1 << i));
          const asset = "/__local-web/" + mod.id + ".js";
          expect(html.includes(asset)).toBe(enabled);
          const response = await get(asset);
          expect(response.status).toBe(enabled ? 200 : 404);
          if (enabled)
            new NodeVM.Script(await response.text()).runInNewContext({
              window: { addEventListener() {} },
              document: { addEventListener() {} },
            });
        }
      } finally {
        await gateway.close();
      }
    }
    const profile = NodePath.join(root.path, "web");
    await NodeFSP.mkdir(profile);
    await app.tab.remove();
    expect((await NodeFSP.stat(profile)).isDirectory()).toBe(true);
  },
);

it("serves drawDB's SQL editor, workers and icon fonts locally under the existing page policy", async () => {
  await using root = await NodeFSP.mkdtempDisposable(NodePath.join(NodeOS.tmpdir(), "drawdb-"));
  const assets = NodePath.join(root.path, "packed");
  packDrawDB(assets);
  const editor = staticEditors[0];
  await NodeFSP.writeFile(
    NodePath.join(root.path, editor.page),
    '<link href="https://cdn.jsdelivr.net/npm/bootstrap-icons@1.11.1/font/bootstrap-icons.css"><link href="https://cdnjs.cloudflare.com/ajax/libs/font-awesome/6.5.2/css/all.min.css">',
  );
  const bundle = connectEditor(editor, editor.hooks.map(([anchor]) => anchor).join("\n"));
  expect(bundle).toContain("/drawdb/monaco-editor/min/vs");
  expect(bundle).not.toContain("cdn.jsdelivr.net");
  const token = "drawdb-fixture";
  const gateway = await startLocalWebGateway({
    token,
    staticFile: (path) => editorFile(editor, root.path, path, false, assets),
  });
  try {
    const get = (path: string) =>
      fetch(gateway.origin + path, { headers: { [LOCAL_WEB_TOKEN_HEADER]: token } });
    const page = await get("/editor/diagrams/1");
    expect(page.headers.get("content-security-policy")).toContain(
      "script-src 'self' 'unsafe-inline' 'unsafe-eval' blob:;",
    );
    const html = await page.text();
    expect(html).not.toContain("https://");
    expect(html).toContain("/drawdb/bootstrap-icons/font/bootstrap-icons.css");
    expect(html).toContain("/drawdb/@fortawesome/fontawesome-free/css/all.min.css");
    for (const file of [
      "monaco-editor/min/vs/loader.js",
      "monaco-editor/min/vs/editor/editor.main.js",
      "monaco-editor/min/vs/base/worker/workerMain.js",
      "monaco-editor/min/vs/basic-languages/sql/sql.js",
      "monaco-editor/min/vs/language/json/jsonWorker.js",
      "bootstrap-icons/font/bootstrap-icons.css",
      "bootstrap-icons/font/fonts/bootstrap-icons.woff2",
      "@fortawesome/fontawesome-free/css/all.min.css",
      "@fortawesome/fontawesome-free/webfonts/fa-solid-900.woff2",
      "monaco-editor/LICENSE",
      "monaco-editor/ThirdPartyNotices.txt",
      "bootstrap-icons/LICENSE",
      "@fortawesome/fontawesome-free/LICENSE.txt",
    ]) {
      const res = await get("/drawdb/" + file);
      expect(res.status, file).toBe(200);
      if (file.endsWith(".js")) expect(res.headers.get("content-type")).toContain("javascript");
      expect((await res.arrayBuffer()).byteLength).toBeGreaterThan(0);
    }
    expect((await get("/drawdb/..%2Findex.html")).status).toBe(404);
    expect(
      await editorFile(
        staticEditors[1],
        root.path,
        "/drawdb/monaco-editor/min/vs/loader.js",
        false,
        assets,
      ),
    ).toBeUndefined();
  } finally {
    await gateway.close();
  }
});

it("serves ChartDB local config and SPA routes while keeping cloud and analytics off", async () => {
  await using root = await NodeFSP.mkdtempDisposable(NodePath.join(NodeOS.tmpdir(), "chartdb-"));
  const editor = staticEditors.find((entry) => entry.id === "chartdb")!;
  await NodeFSP.writeFile(
    NodePath.join(root.path, editor.page),
    "<html><body>chartdb</body></html>",
  );
  const config = await editorFile(editor, root.path, "/config.js", false);
  expect(config?.type).toBe("text/javascript; charset=utf-8");
  expect(config?.data.toString("utf8")).toContain('HIDE_CHARTDB_CLOUD: "true"');
  expect(config?.data.toString("utf8")).toContain('DISABLE_ANALYTICS: "true"');
  const diagram = await editorFile(editor, root.path, "/diagrams/local-1", false);
  expect(Buffer.from(diagram!.data).toString("utf8")).toContain("chartdb");
  expect(await editorFile(editor, root.path, "/..%2Fmods.json", false)).toBeUndefined();
});
