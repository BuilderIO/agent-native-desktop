import * as NodeTest from "node:test";
import * as NodeAssert from "node:assert/strict";
import * as NodeFSP from "node:fs/promises";
import * as NodeChildProcess from "node:child_process";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";
NodeTest.test("native helper excludes secure subroles as well as legacy roles", async (context) => {
  if (
    !(await NodeFSP.access("/usr/bin/swiftc").then(
      () => true,
      () => false,
    ))
  ) {
    context.skip("Swift compiler unavailable");
    return;
  }
  const dir = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "ax-policy-"));
  try {
    const exe = NodePath.join(dir, "policy");
    NodeChildProcess.execFileSync(
      "/usr/bin/swiftc",
      [
        "-D",
        "AX_SECURITY_SELF_TEST",
        NodeURL.fileURLToPath(new URL("./helper/Control.swift", import.meta.url)),
        "-o",
        exe,
      ],
      { stdio: ["ignore", "pipe", "pipe"] },
    );
    NodeAssert.match(
      NodeChildProcess.execFileSync(exe, [], { encoding: "utf8" }),
      /secure field policy passed/,
    );
  } finally {
    await NodeFSP.rm(dir, { recursive: true, force: true });
  }
});
