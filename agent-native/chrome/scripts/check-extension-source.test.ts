import { test } from "node:test";
import { strict as assert } from "node:assert";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { checkExtension } from "./check-extension-source.ts";

test("detects forbidden layers, credential fields, and provider hosts", async () => {
  const root = await mkdtemp(join(tmpdir(), "extension-check-"));
  try {
    await mkdir(join(root, ".output/chrome-mv3"), { recursive: true });
    const manifest = join(root, ".output/chrome-mv3/manifest.json");
    await writeFile(manifest, JSON.stringify({ optional_host_permissions: ["https://*/*"] }));
    assert.deepEqual(await checkExtension(root), []);
    await mkdir(join(root, "src/agent"), { recursive: true });
    await writeFile(join(root, "bad.ts"), "const apiKey = 1");
    await writeFile(manifest, JSON.stringify({ host_permissions: ["https://api.openai.com/*"] }));
    const errors = await checkExtension(root);
    assert.equal(errors.length, 3);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
