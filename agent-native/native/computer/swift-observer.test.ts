import * as NodeAssert from "node:assert/strict";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeTest from "node:test";
import { observeWithSwift } from "./swift-observer.ts";

NodeTest.test("observer validates the expected PID, bundle and marker", async () => {
  const directory = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "observer-test-"));
  const executable = NodePath.join(directory, "observer");
  const fixture = (body: string) => `#!${process.execPath}\n${body}\n`;
  try {
    await NodeFSP.writeFile(
      executable,
      fixture(
        `process.stdout.write(JSON.stringify({status:'ok',pid:Number(process.argv[2]),bundleId:process.argv[3],matches:[{role:'AXStaticText',text:process.argv[4]}],truncated:false,visited:2}));`,
      ),
      { mode: 0o700 },
    );
    const options = { executable, pid: 123, bundleId: "fixture.unique", marker: "qa-marker" };
    const result = await observeWithSwift(options);
    NodeAssert.equal(result.status, "ok");
    if (result.status !== "ok") throw new Error("Expected fixture observation");
    NodeAssert.deepEqual(result.matches, [{ role: "AXStaticText", text: "qa-marker" }]);
    NodeAssert.match(result.sha256, /^[a-f0-9]{64}$/);
    await NodeFSP.writeFile(
      executable,
      fixture(
        `process.stdout.write(JSON.stringify({status:'ok',pid:999,bundleId:'fixture.unique',matches:[],truncated:false,visited:1}));`,
      ),
    );
    await NodeAssert.rejects(observeWithSwift(options), /Invalid observer response/);
    await NodeFSP.writeFile(
      executable,
      fixture(
        `process.stdout.write(JSON.stringify({status:'unavailable',reason:'accessibility-unavailable'}));`,
      ),
    );
    NodeAssert.deepEqual(await observeWithSwift(options), {
      status: "unavailable",
      reason: "accessibility-unavailable",
    });
    await NodeAssert.rejects(
      observeWithSwift({ ...options, pid: 0 }),
      /Invalid observation target/,
    );
  } finally {
    await NodeFSP.rm(directory, { recursive: true, force: true });
  }
});
