import * as NodeTest from "node:test";
import * as NodeAssert from "node:assert/strict";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { check, idFromKey, inventory } from "./check-extension-disposition.ts";

NodeTest.test(
  "discovers extension manifests and detects missing or wrong dispositions",
  async () => {
    const root = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "chrome-disposition-"));
    try {
      await NodeFSP.mkdir(NodePath.join(root, "extension"), { recursive: true });
      await NodeFSP.mkdir(NodePath.join(root, "web"), { recursive: true });
      const key = Buffer.from("public key").toString("base64");
      await NodeFSP.writeFile(
        NodePath.join(root, "extension", "manifest.json"),
        JSON.stringify({ manifest_version: 3, key }),
      );
      await NodeFSP.writeFile(
        NodePath.join(root, "web", "manifest.json"),
        JSON.stringify({ name: "web app" }),
      );
      const entries = await inventory(root);
      NodeAssert.deepEqual(entries, [{ path: "extension/manifest.json", id: idFromKey(key) }]);
      NodeAssert.equal(check(entries, "").length, 1);
      NodeAssert.equal(
        check(entries, "| `extension/manifest.json` | `incorrect` | keep |").length,
        1,
      );
      NodeAssert.deepEqual(
        check(entries, `| \`extension/manifest.json\` | \`${entries[0]!.id}\` | keep |`),
        [],
      );
      NodeAssert.equal(check([], "").length, 1);
    } finally {
      await NodeFSP.rm(root, { recursive: true, force: true });
    }
  },
);
