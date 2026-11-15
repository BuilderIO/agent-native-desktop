import * as NodeTest from "node:test";
import * as NodeAssert from "node:assert";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { checkBaseline } from "./check-chrome-baseline.ts";

NodeTest.test("baseline requires the pinned license and attribution", async () => {
  const dir = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "chrome-baseline-"));
  try {
    for (const name of ["baseline.json", "NOTICE", "LICENSE-Nanobrowser"])
      await NodeFSP.cp(NodePath.resolve("agent-native/chrome", name), NodePath.join(dir, name));
    const baseline = JSON.parse(
      await NodeFSP.readFile(NodePath.join(dir, "baseline.json"), "utf8"),
    );
    NodeAssert.strict.equal(baseline.chromeDevtoolsMcpVersion, "1.12.0");
    await checkBaseline(dir);
    await NodeFSP.writeFile(NodePath.join(dir, "LICENSE-Nanobrowser"), "altered");
    await NodeAssert.strict.rejects(checkBaseline(dir), /hash mismatch/);
    await NodeFSP.rm(NodePath.join(dir, "NOTICE"));
    await NodeFSP.rm(NodePath.join(dir, "LICENSE-Nanobrowser"));
    await NodeAssert.strict.rejects(checkBaseline(dir), /ENOENT/);
  } finally {
    await NodeFSP.rm(dir, { recursive: true, force: true });
  }
});
