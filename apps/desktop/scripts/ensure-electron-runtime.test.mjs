import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";

import { assert, describe, it } from "vite-plus/test";

import { isDirectEntry } from "./ensure-electron-runtime.mjs";

describe("ensure-electron-runtime entrypoint check", () => {
  it("matches both direct paths and symlinked temp paths such as macOS /tmp -> /private/tmp", () => {
    const tempDir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "ensure-electron-entry-"));
    try {
      const targetDir = NodePath.join(tempDir, "real");
      const symlinkDir = NodePath.join(tempDir, "link");
      NodeFS.mkdirSync(targetDir, { recursive: true });
      const scriptPath = NodePath.join(targetDir, "ensure-electron-runtime.mjs");
      NodeFS.writeFileSync(scriptPath, "");
      NodeFS.symlinkSync(targetDir, symlinkDir);

      const moduleUrl = NodeURL.pathToFileURL(NodeFS.realpathSync(scriptPath)).href;
      assert.isTrue(isDirectEntry(scriptPath, moduleUrl));
      assert.isTrue(
        isDirectEntry(NodePath.join(symlinkDir, "ensure-electron-runtime.mjs"), moduleUrl),
      );
      assert.isFalse(isDirectEntry(undefined, moduleUrl));
      assert.isFalse(isDirectEntry(NodePath.join(targetDir, "other.mjs"), moduleUrl));
    } finally {
      NodeFS.rmSync(tempDir, { recursive: true, force: true });
    }
  });
});
