import * as NodeAssert from "node:assert/strict";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import {
  mergeUpdateManifests,
  parseUpdateManifest,
  serializeUpdateManifest,
} from "../../scripts/lib/update-manifest.ts";

// The publisher has no package install. Only admit named assets from this run's verified builds.
const [, , input, output, version] = process.argv;
NodeAssert.match(version, /^0\.2\.\d+$/);
await NodeFSP.mkdir(output);
async function collect(arch, dir) {
  const path = NodePath.join(dir, "latest-mac.yml");
  const manifest = parseUpdateManifest(await NodeFSP.readFile(path, "utf8"), path, "macOS");
  NodeAssert.equal(manifest.version, version);
  NodeAssert.equal(manifest.files.length, 2);
  for (const ext of ["zip", "dmg"]) {
    const name = `Agent-Native-${version}-${arch}.${ext}`;
    const file = manifest.files.find((entry) => entry.url === name);
    NodeAssert.ok(file, "Missing " + name);
    const source = NodePath.join(dir, name);
    const hash = NodeCrypto.createHash("sha512");
    for await (const chunk of NodeFS.createReadStream(source)) hash.update(chunk);
    NodeAssert.ok(
      file.size > 0 &&
        file.size === (await NodeFSP.stat(source)).size &&
        file.sha512 === hash.digest("base64"),
      "Size or digest mismatch for " + name,
    );
    NodeAssert.ok((await NodeFSP.stat(source + ".blockmap")).size > 0);
    await NodeFSP.link(source, NodePath.join(output, name));
    await NodeFSP.link(source + ".blockmap", NodePath.join(output, name + ".blockmap"));
    if (ext === "dmg")
      await NodeFSP.link(source, NodePath.join(output, "Agent-Native-" + arch + ".dmg"));
  }
  return manifest;
}

// download-artifact extracts a single pattern match directly into the destination.
const armDir = NodePath.join(input, "verified-arm64");
const intelDir = NodePath.join(input, "verified-x64");
const hasIntel = NodeFS.existsSync(intelDir);
const arm = await collect("arm64", hasIntel || NodeFS.existsSync(armDir) ? armDir : input);
const merged = hasIntel ? mergeUpdateManifests(arm, await collect("x64", intelDir), "macOS") : arm;
const zip = arm.files.find((file) => file.url.endsWith(".zip"));
const yaml = serializeUpdateManifest(
  {
    ...merged,
    extras: { ...merged.extras, path: zip.url, sha512: zip.sha512 },
  },
  { platformLabel: "macOS" },
);
// Preserve the unquoted version used by the team-latest rollback guard.
await NodeFSP.writeFile(
  NodePath.join(output, "latest-mac.yml"),
  yaml.replace(/^version: .+/u, "version: " + version),
);
