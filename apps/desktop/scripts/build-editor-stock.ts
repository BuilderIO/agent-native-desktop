// Builds the unmodified production edition of a source-only app with the same pipeline the
// app uses on a device, packs it with stock.json, and proves the archive installs through
// the app's own downloader. Run only on a disposable worker without signing or publishing
// permissions. Usage: node apps/desktop/scripts/build-editor-stock.ts <id> <out-dir>
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { editorSourceById, releaseStockApps } from "@agent-native/shell/editorSources";
import {
  createEditorSourceEditions,
  editorModsName,
} from "../src/electron/EditorSourceEditions.ts";
import {
  checkBundledStock,
  createStockDownloads,
  writeStockManifest,
} from "../src/electron/EditorStock.ts";

const [id, outArg] = process.argv.slice(2);
const spec = id ? editorSourceById(id) : undefined;
if (!id || !spec || !releaseStockApps.has(id) || !outArg) {
  console.error(`Usage: build-editor-stock.ts <${[...releaseStockApps].join("|")}> <out-dir>`);
  process.exit(2);
}
const repo = NodePath.resolve(import.meta.dirname, "../../..");
const out = NodePath.resolve(outArg);
const work = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), `stock-${id}-`));
try {
  const editions = createEditorSourceEditions(NodePath.join(work, "profile"), {
    basePatchesDir: (app) => NodePath.join(repo, "agent-native/upstream/mods", editorModsName(app)),
  });
  await editions.ensureTools(id, async () => true);
  await editions.installBase(id);
  const dist = await editions.activeDist(id);
  if (!dist || dist.preview) throw new Error(`${spec.name} produced no saved build.`);

  const stage = NodePath.join(work, "stock");
  NodeFS.cpSync(dist.dir, stage, { recursive: true, verbatimSymlinks: true });
  const manifest = writeStockManifest(stage, spec);
  const count = checkBundledStock(stage, spec);

  NodeFS.mkdirSync(out, { recursive: true });
  const archive = NodePath.join(out, `${id}-${spec.version}.zip`);
  NodeFS.rmSync(archive, { force: true });
  // -X drops extra attributes, -y would store links as links: leave it off so a link fails.
  NodeChildProcess.execFileSync("zip", ["-X", "-q", "-r", archive, "."], { cwd: stage });
  const data = NodeFS.readFileSync(archive);
  const pin = { size: data.length, sha256: NodeCrypto.hash("sha256", data) };

  // Install the archive exactly as a device would and read every file back.
  const proof = createStockDownloads(
    NodePath.join(work, "device"),
    async () =>
      new Response(new Uint8Array(data), { headers: { "content-length": String(data.length) } }),
  );
  const pinned = { ...spec, stock: { url: "https://release.invalid/stock.zip", ...pin } };
  const installed = await proof.ensure(pinned);
  if (!installed) throw new Error("The archive did not install.");
  if (checkBundledStock(installed.dir, pinned) !== count)
    throw new Error("The installed copy differs from the build.");

  if (spec.kind === "node-angular") {
    const workspace = await editions.prepare(id);
    const catalog = NodeFS.readFileSync(
      NodePath.join(workspace, "src/app/plugins/bundled-plugins.const.ts"),
      "utf8",
    );
    const paths = Array.from(
      catalog.matchAll(/['"](assets\/bundled-plugins\/[\w-]+)['"]/g),
      (m) => m[1]!,
    );
    if (!paths.length) throw new Error("No bundled plugins found in the app catalog.");
    for (const path of paths) {
      const folder = NodePath.join(workspace, "src", path);
      const files = NodeFS.readdirSync(folder, { recursive: true, withFileTypes: true });
      const required = new Set(["manifest.json", "plugin.js"]);
      for (const file of files) {
        if (file.isFile())
          required.add(NodePath.relative(folder, NodePath.join(file.parentPath, file.name)));
      }
      for (const file of required) {
        const name = path + "/" + file;
        const bytes = NodeFS.readFileSync(NodePath.join(installed.dir, name));
        if (!installed.verifyAsset(name, bytes)) throw new Error(`Missing plugin file: ${name}`);
      }
    }
    console.log("Verified bundled plugins:", paths);
  }

  const record = { id, version: spec.version, revision: spec.revision, files: count, ...pin };
  NodeFS.writeFileSync(
    NodePath.join(out, `${id}-${spec.version}.json`),
    JSON.stringify(record, null, 2) + "\n",
  );
  console.log(JSON.stringify({ ...record, index: manifest.files["index.html"] }));
} finally {
  NodeFS.rmSync(work, { recursive: true, force: true });
}
