// oxlint-disable effecttsgo/node-builtin-import -- Exercise the static site build in a temporary directory.
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { jsoncrack } from "./jsoncrack.ts";
import { describe, expect, it } from "vite-plus/test";
import {
  applyJsonPatch,
  createJsonPatch,
  findArrayOutliers,
  jsoncrackMods,
} from "../../../../../agent-native/upstream/packages/mods/desktop/localWeb/jsoncrackMods.ts";

describe("JSON Crack mods", () => {
  it("generates RFC 6902 patches that round-trip cleanly across nested objects, arrays, and escaped keys", () => {
    const cases: readonly [unknown, unknown][] = [
      [
        {
          name: "Acme",
          "a/b~c": 1,
          tags: ["core", "v1", "beta"],
          meta: { active: true, retries: 3, legacy: "old" },
        },
        {
          name: "Acme Corp",
          "a/b~c": 2,
          tags: ["core", "v2"],
          meta: { active: true, retries: 5, owner: "steve" },
          added: [null, false, { nested: "ok" }],
        },
      ],
      [{ items: [1, 2] }, { items: [1, 2, 3, 4] }],
      [{ identical: true }, { identical: true }],
      [{ rootChange: 1 }, ["replaced", "root"]],
    ];

    for (const [before, after] of cases) {
      const ops = createJsonPatch(before, after);
      const patched = applyJsonPatch(before, ops);
      expect(patched).toEqual(after);
    }

    const escapedOps = createJsonPatch({ "a/b~c": 1 }, { "a/b~c": 2 });
    expect(escapedOps).toEqual([{ op: "replace", path: "/a~1b~0c", value: 2 }]);
  });

  it("flags array objects with missing keys, extra keys, or inconsistent value types", () => {
    const doc = {
      users: [
        { id: 1, name: "Ada", age: 36, role: "admin" },
        { id: 2, name: "Grace", age: 42, role: "editor" },
        { id: 3, name: "Linus", age: "54" },
        { id: 4, name: "Ken", age: 50, role: "admin", tempFlag: true },
      ],
    };

    const outliers = findArrayOutliers(doc);
    expect(outliers).toHaveLength(2);
    expect(outliers[0]!.index).toBe(2);
    expect(outliers[0]!.missingKeys).toEqual(["role"]);
    expect(outliers[0]!.typeMismatches).toEqual([
      { key: "age", actual: "string", expected: "number" },
    ]);
    expect(outliers[1]!.index).toBe(3);
    expect(outliers[1]!.extraKeys).toEqual(["tempFlag"]);
  });

  it("exposes both independently toggleable JSON Crack mods with zero em-dashes", () => {
    expect(jsoncrackMods.map((m) => m.id)).toEqual(["create-patch", "find-outliers"]);
    expect(jsoncrackMods[0]!.downloadFilename).toBe("patch.json");
    for (const mod of jsoncrackMods) {
      expect(mod.script).toBeTruthy();
      expect(mod.name).not.toContain("\u2014");
      expect(mod.description).not.toContain("\u2014");
    }
  });
});

it("builds JSON Crack with the installed Monaco peer, both workers and license notices", async () => {
  await using root = await NodeFSP.mkdtempDisposable(NodePath.join(NodeOS.tmpdir(), "jsoncrack-"));
  const app = NodePath.join(root.path, "apps/www");
  const modules = NodePath.join(app, "node_modules");
  const source = NodePath.join(app, "src/features/editor/TextEditor.tsx");
  const write = async (path: string, text: string) => {
    await NodeFSP.mkdir(NodePath.dirname(path), { recursive: true });
    await NodeFSP.writeFile(path, text);
  };
  await write(
    source,
    'loader.config({paths:{vs:"https://unpkg.com/monaco-editor@0.55.1/min/vs"}})',
  );
  await write(
    NodePath.join(modules, "@monaco-editor/react/index.js"),
    'throw new Error("should not execute")',
  );
  const assets = [
    "LICENSE",
    "ThirdPartyNotices.txt",
    "min/vs/loader.js",
    "min/vs/assets/editor.worker.js",
    "min/vs/assets/json.worker.js",
  ];
  await write(NodePath.join(modules, "monaco-editor/package.json"), '{"version":"0.55.1"}');
  for (const file of assets) await write(NodePath.join(modules, "monaco-editor", file), file);
  await jsoncrack.staticSite!.build!.prepare!(root.path);
  expect(await NodeFSP.readFile(source, "utf8")).toBe(
    'loader.config({paths:{vs:"/monaco/min/vs"}})',
  );
  for (const file of assets)
    expect(await NodeFSP.readFile(NodePath.join(app, "public/monaco", file), "utf8")).toBe(file);
  expect(jsoncrack.guest?.allowedReadOrigins).toBeUndefined();
});
