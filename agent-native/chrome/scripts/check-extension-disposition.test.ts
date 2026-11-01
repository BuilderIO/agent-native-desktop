import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { check, idFromKey, inventory } from "./check-extension-disposition.ts";

test("discovers extension manifests and detects missing or wrong dispositions", async () => {
  const root = await mkdtemp(join(tmpdir(), "chrome-disposition-"));
  try {
    await mkdir(join(root, "extension"), { recursive: true });
    await mkdir(join(root, "web"), { recursive: true });
    const key = Buffer.from("public key").toString("base64");
    await writeFile(
      join(root, "extension", "manifest.json"),
      JSON.stringify({ manifest_version: 3, key }),
    );
    await writeFile(join(root, "web", "manifest.json"), JSON.stringify({ name: "web app" }));
    const entries = await inventory(root);
    assert.deepEqual(entries, [{ path: "extension/manifest.json", id: idFromKey(key) }]);
    assert.equal(check(entries, "").length, 1);
    assert.equal(check(entries, "| `extension/manifest.json` | `incorrect` | keep |").length, 1);
    assert.deepEqual(
      check(entries, `| \`extension/manifest.json\` | \`${entries[0]!.id}\` | keep |`),
      [],
    );
    assert.equal(check([], "").length, 1);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
