import * as NodeTest from "node:test";
import * as NodeAssert from "node:assert";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import * as NodeOS from "node:os";
import { checkExtension } from "./check-extension-source.ts";

NodeTest.test("detects forbidden layers, credential fields, and provider hosts", async () => {
  const root = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "extension-check-"));
  try {
    await NodeFSP.mkdir(NodePath.join(root, ".output/chrome-mv3"), { recursive: true });
    const manifest = NodePath.join(root, ".output/chrome-mv3/manifest.json");
    await NodeFSP.writeFile(
      manifest,
      JSON.stringify({ optional_host_permissions: ["https://*/*"] }),
    );
    NodeAssert.strict.deepEqual(await checkExtension(root), []);
    await NodeFSP.mkdir(NodePath.join(root, "src/agent"), { recursive: true });
    await NodeFSP.writeFile(NodePath.join(root, "bad.ts"), "const apiKey = 1");
    await NodeFSP.writeFile(
      manifest,
      JSON.stringify({ host_permissions: ["https://api.openai.com/*"] }),
    );
    const errors = await checkExtension(root);
    NodeAssert.strict.equal(errors.length, 3);
  } finally {
    await NodeFSP.rm(root, { recursive: true, force: true });
  }
});
