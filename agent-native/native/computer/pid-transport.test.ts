import * as NodeTest from "node:test";
import * as NodeAssert from "node:assert/strict";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { createPidTransport } from "./pid-transport.ts";

NodeTest.test("fixed target, unavailable permission, and abort of owned child", async () => {
  const dir = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "pid-transport-test-"));
  const fixture = NodePath.join(dir, "helper");
  const pidFile = NodePath.join(dir, "pid");
  await NodeFSP.writeFile(
    fixture,
    `#!${process.execPath}\nconst fs=require('fs'),r=require('readline'); fs.writeFileSync(${JSON.stringify(pidFile)},String(process.pid)); r.createInterface({input:process.stdin}).on('line',l=>{const x=JSON.parse(l); if(x.args.text==='wait') return; process.stdout.write(JSON.stringify({id:x.id,result:{isError:true,content:[{type:'text',text:'accessibility-unavailable'}]}})+'\\n')});\n`,
    { mode: 0o700 },
  );
  const identity = {
    pid: 123,
    bundleId: "test.owned",
    bundlePath: "/tmp/owned.app",
    targetKey: "owned",
  };
  const transport = createPidTransport({ executable: fixture, identity });
  try {
    identity.targetKey = "changed";
    await NodeAssert.rejects(
      transport.call("query", { app: "changed", text: "x" }, new AbortController().signal),
      /target/,
    );
    await NodeAssert.rejects(
      transport.call(
        "query",
        { app: "owned", text: "x", pid: "456" },
        new AbortController().signal,
      ),
      /request/,
    );
    const result = await transport.call(
      "query",
      { app: "owned", text: "x" },
      new AbortController().signal,
    );
    NodeAssert.deepEqual(result, {
      isError: true,
      content: [{ type: "text", text: "accessibility-unavailable" }],
    });
    const childPid = Number(await NodeFSP.readFile(pidFile, "utf8"));
    const controller = new AbortController();
    const pending = transport.call("query", { app: "owned", text: "wait" }, controller.signal);
    controller.abort();
    await NodeAssert.rejects(pending, /unavailable/);
    await transport.terminated;
    NodeAssert.throws(() => process.kill(childPid, 0));
  } finally {
    transport.close();
    await NodeFSP.rm(dir, { recursive: true, force: true });
  }
});
