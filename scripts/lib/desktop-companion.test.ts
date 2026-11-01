// @effect-diagnostics nodeBuiltinImport:off -- Node test fixtures validate the native packaging boundary without running Effect fibers.
import * as NodeTest from "node:test";
import * as NodeAssert from "node:assert/strict";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import * as NodeOS from "node:os";
import { stageDesktopCompanion } from "./desktop-companion.ts";
NodeTest.test(
  "unsealed, writable, and redirected companion inputs cannot create packaged resources",
  async (context) => {
    const available = await Promise.all(
      ["/usr/bin/plutil", "/usr/bin/codesign"].map((tool) =>
        NodeFSP.access(tool).then(
          () => true,
          () => false,
        ),
      ),
    );
    if (!available.every(Boolean)) {
      context.skip("macOS verification tools unavailable");
      return;
    }
    const root = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "companion-input-"));
    try {
      const source = NodePath.join(root, "source.app"),
        target = NodePath.join(root, "resources/companion/Clips.app");
      await NodeFSP.mkdir(NodePath.join(source, "Contents"), { recursive: true });
      await NodeFSP.writeFile(
        NodePath.join(source, "Contents/Info.plist"),
        '<?xml version="1.0"?><!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd"><plist version="1.0"><dict><key>CFBundleIdentifier</key><string>com.clips.tray</string><key>AgentNativeReturnProtocol</key><integer>1</integer></dict></plist>',
      );
      await NodeAssert.rejects(stageDesktopCompanion(source, target), /ad-hoc signing/);
      await NodeFSP.chmod(source, 0o777);
      await NodeAssert.rejects(stageDesktopCompanion(source, target), /owned immutable/);
      await NodeFSP.chmod(source, 0o755);
      const link = NodePath.join(root, "redirect.app");
      await NodeFSP.symlink(source, link);
      await NodeAssert.rejects(stageDesktopCompanion(link, target), /owned immutable/);
      await NodeAssert.rejects(NodeFSP.access(target));
    } finally {
      await NodeFSP.rm(root, { recursive: true, force: true });
    }
  },
);
