// Exercise a clean install through the same source and patch path as Desktop.
import { rewritePluginRunner } from "../src/electron/SuperProductivityAssets.ts";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { editorSourceById, sourceFirstApps } from "@agent-native/shell/editorSources";
import {
  createEditorSourceEditions,
  editorModsName,
} from "../src/electron/EditorSourceEditions.ts";

const id = process.argv[2];
const spec = id ? editorSourceById(id) : undefined;
if (!id || !spec || !sourceFirstApps.has(id)) {
  console.error(`Usage: build-editor-stock.ts <${[...sourceFirstApps].join("|")}>`);
  process.exit(2);
}
const repo = NodePath.resolve(import.meta.dirname, "../../..");
const work = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), `stock-${id}-`));
try {
  const editions = createEditorSourceEditions(NodePath.join(work, "profile"), {
    basePatchesDir: (app) => NodePath.join(repo, "agent-native/upstream/mods", editorModsName(app)),
  });
  await editions.ensureTools(id, async () => true);
  await editions.installBase(id);
  const dist = await editions.activeDist(id);
  if (!dist || dist.preview) throw new Error(`${spec.name} produced no saved build.`);

  if (spec.kind === "node-angular") {
    const plugins = await editions.originalPlugins(id);
    if (!plugins || plugins.dir !== dist.dir) throw new Error("Missing original plugins.");
    const runner = NodeFS.readdirSync(dist.dir).some((name) => {
      if (!name.endsWith(".js")) return false;
      const script = NodeFS.readFileSync(NodePath.join(dist.dir, name), "utf8");
      return rewritePluginRunner(script) !== script;
    });
    if (!runner) throw new Error("The built-in plugin runner no longer matches the app.");
  }
  console.log(JSON.stringify({ id, version: spec.version, revision: spec.revision }));
} finally {
  NodeFS.rmSync(work, { recursive: true, force: true });
}
