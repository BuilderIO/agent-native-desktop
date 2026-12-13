import * as NodeAssert from "node:assert";
import * as NodeFSP from "node:fs/promises";
import * as NodeModule from "node:module";
import * as NodePath from "node:path";

// Use the same block boundaries and checksums as the pinned desktop packager.
const desktop = NodeModule.createRequire(
  new URL("../../apps/desktop/package.json", import.meta.url),
);
const builder = NodeModule.createRequire(desktop.resolve("electron-builder"));
const packager = NodeModule.createRequire(builder.resolve("app-builder-lib/package.json"));
const { buildBlockMap } = packager("./out/targets/blockmap/blockmap.js");
const yaml = packager("js-yaml");

const dmg = process.argv[2];
const manifest = NodePath.join(NodePath.dirname(dmg), "latest-mac.yml");
const update = yaml.load(await NodeFSP.readFile(manifest, "utf8"));
const entry = update.files.find((file) => file.url === NodePath.basename(dmg));
NodeAssert.ok(entry && entry.url.endsWith(".dmg"), "Missing signed DMG in latest-mac.yml");
const zip = update.files.find((file) => file.url === update.path);
NodeAssert.ok(
  zip && zip.url.endsWith(".zip") && zip.sha512 === update.sha512,
  "Expected ZIP updater",
);

// Signing and stapling change the final bytes after electron-builder has written both files.
// An explicit output path keeps the map external and the notarized image byte-for-byte intact.
const { size, sha512 } = await buildBlockMap(dmg, "gzip", `${dmg}.blockmap`);
Object.assign(entry, { size, sha512 });
await NodeFSP.writeFile(manifest, yaml.dump(update, { lineWidth: -1 }));
