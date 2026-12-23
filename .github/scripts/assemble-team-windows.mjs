import * as NodeAssert from "node:assert/strict";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import { parseUpdateManifest, serializeUpdateManifest } from "../../scripts/lib/update-manifest.ts";

// The publisher has no package install. Only admit the verified x64 installer, its blockmap, and matching latest.yml.
const [, , input, output, version] = process.argv;
NodeAssert.match(version ?? "", /^0\.2\.\d+$/);

async function stageFile(source, destination) {
  await NodeFSP.rm(destination, { force: true });
  try {
    await NodeFSP.link(source, destination);
  } catch (error) {
    if (error && typeof error === "object" && "code" in error && error.code === "EXDEV") {
      await NodeFSP.copyFile(source, destination);
      return;
    }
    throw error;
  }
}

await NodeFSP.mkdir(output, { recursive: true });

const manifestPath = NodePath.join(input, "latest.yml");
const manifest = parseUpdateManifest(
  await NodeFSP.readFile(manifestPath, "utf8"),
  manifestPath,
  "Windows",
);
NodeAssert.equal(manifest.version, version);
NodeAssert.equal(manifest.files.length, 1, "Expected a single Windows x64 installer in latest.yml");

const name = `Agent-Native-${version}-x64.exe`;
const file = manifest.files.find((entry) => entry.url === name);
NodeAssert.ok(file, "Missing " + name);

const source = NodePath.join(input, name);
const hash = NodeCrypto.createHash("sha512");
for await (const chunk of NodeFS.createReadStream(source)) hash.update(chunk);
NodeAssert.ok(
  file.size > 0 &&
    file.size === (await NodeFSP.stat(source)).size &&
    file.sha512 === hash.digest("base64"),
  "Size or digest mismatch for " + name,
);

const blockmapName = `${name}.blockmap`;
const blockmapSource = NodePath.join(input, blockmapName);
NodeAssert.ok(
  (await NodeFSP.stat(blockmapSource)).size > 0,
  "Missing or empty blockmap " + blockmapName,
);

await stageFile(source, NodePath.join(output, name));
await stageFile(blockmapSource, NodePath.join(output, blockmapName));

const yaml = serializeUpdateManifest(
  {
    ...manifest,
    extras: { ...manifest.extras, path: name, sha512: file.sha512 },
  },
  { platformLabel: "Windows" },
);

// Preserve the unquoted version format used by team release manifests.
await NodeFSP.writeFile(
  NodePath.join(output, "latest.yml"),
  yaml.replace(/^version: .+/u, "version: " + version),
);
