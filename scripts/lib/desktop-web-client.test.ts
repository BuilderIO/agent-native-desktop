// @effect-diagnostics nodeBuiltinImport:off - Host-owned local process and packaging boundaries use Node primitives.
import * as NodeTest from "node:test";
import * as NodeAssert from "node:assert/strict";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { syncDesktopWebClient } from "./desktop-web-client.ts";

NodeTest.test(
  "packaging replaces stale server client and removes obsolete assets even when bundles were not rebuilt",
  async () => {
    const root = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "desktop-client-"));
    const source = NodePath.join(root, "web"),
      target = NodePath.join(root, "server", "client");
    try {
      await NodeFSP.mkdir(source, { recursive: true });
      await NodeFSP.mkdir(target, { recursive: true });
      await NodeFSP.writeFile(NodePath.join(source, "index.html"), "new listener");
      await NodeFSP.writeFile(NodePath.join(source, "current.js"), "current");
      await NodeFSP.writeFile(NodePath.join(target, "index.html"), "stale listener");
      await NodeFSP.writeFile(NodePath.join(target, "obsolete.js"), "stale");
      await syncDesktopWebClient(source, target);
      NodeAssert.equal(
        await NodeFSP.readFile(NodePath.join(target, "index.html"), "utf8"),
        "new listener",
      );
      NodeAssert.deepEqual((await NodeFSP.readdir(target)).sort(), ["current.js", "index.html"]);
      await NodeFSP.rm(NodePath.join(source, "index.html"));
      await NodeAssert.rejects(syncDesktopWebClient(source, target));
      NodeAssert.equal(
        await NodeFSP.readFile(NodePath.join(target, "index.html"), "utf8"),
        "new listener",
      );
    } finally {
      await NodeFSP.rm(root, { recursive: true, force: true });
    }
  },
);
