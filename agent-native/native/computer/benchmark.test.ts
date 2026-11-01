import * as NodeAssert from "node:assert/strict";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeTest from "node:test";
import { runBenchmark } from "./benchmark.ts";

NodeTest.test("reports three unavailable rows and no invented winner", async () => {
  const result = await runBenchmark({ pid: 123 });
  NodeAssert.deepEqual(
    result.rows.map((row) => row.status),
    ["unavailable", "unavailable", "unavailable"],
  );
  NodeAssert.equal(result.winner, null);
  NodeAssert.equal(result.targetPid, 123);
  await NodeAssert.rejects(runBenchmark({ pid: 0 }), /PID/);
});

NodeTest.test(
  "hashes real fixture MCP bytes without treating capability inventory as a task result",
  async () => {
    const directory = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "benchmark-test-"));
    const executable = NodePath.join(directory, "fixture");
    const script = `#!${process.execPath}
const readline = require('node:readline');
if (process.argv[2] !== 'mcp' || process.env.OPEN_COMPUTER_USE_DISABLE_APP_AGENT_PROXY !== '1' || process.env.OPEN_COMPUTER_USE_VISUAL_CURSOR !== 'off' || process.env.OPEN_COMPUTER_USE_ACTION_READ_BACK !== '0' || process.env.HOME !== process.env.TMPDIR) process.exit(2);
readline.createInterface({input:process.stdin}).on('line', line => {
 const request = JSON.parse(line);
 if (request.method === 'initialize') process.stdout.write(JSON.stringify({jsonrpc:'2.0',id:1,result:{protocolVersion:'2025-03-26'}})+'\\n');
 else if (request.method === 'tools/list') process.stdout.write(JSON.stringify({jsonrpc:'2.0',id:2,result:{tools:[{name:'query'}]}})+'\\n');
 else if (request.method !== 'notifications/initialized') process.exit(3);
});
`;
    try {
      await NodeFSP.writeFile(executable, script, { mode: 0o700 });
      const report = await runBenchmark({
        pid: 123,
        ocu: executable,
        peekaboo: executable,
        swift: executable,
      });
      NodeAssert.equal(report.rows[0].status, "not-measured");
      NodeAssert.equal(report.rows[0].probe?.toolCount, 1);
      NodeAssert.match(report.rows[0].probe?.sha256 ?? "", /^[a-f0-9]{64}$/);
      NodeAssert.deepEqual(
        report.rows.slice(1).map((row) => row.status),
        ["not-measured", "not-measured"],
      );
      NodeAssert.equal(report.winner, null);
      const bad = await runBenchmark({ ocu: NodePath.join(directory, "missing") });
      NodeAssert.equal(bad.rows[0].status, "unavailable");
    } finally {
      await NodeFSP.rm(directory, { recursive: true, force: true });
    }
  },
);

NodeTest.test("checks unique identity before a query and refuses duplicates", async () => {
  const directory = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "benchmark-identity-"));
  const helper = NodePath.join(directory, "identity");
  const executable = NodePath.join(directory, "ocu");
  const sentinel = NodePath.join(directory, "queried");
  const identityScript = (unique: boolean) => `#!${process.execPath}
process.stdout.write(JSON.stringify({pid:Number(process.argv[2]),bundleId:process.argv[3],unique:${unique}}));
`;
  const ocuScript = `#!${process.execPath}
const readline = require('node:readline');
const fs = require('node:fs');
readline.createInterface({input:process.stdin}).on('line', line => {
 const req = JSON.parse(line);
 if (req.method === 'initialize') process.stdout.write(JSON.stringify({jsonrpc:'2.0',id:req.id,result:{protocolVersion:'2025-03-26'}})+'\\n');
 else if (req.method === 'tools/list') process.stdout.write(JSON.stringify({jsonrpc:'2.0',id:req.id,result:{tools:[{name:'query'}]}})+'\\n');
 else if (req.method === 'tools/call') {
  if (req.params.name !== 'query' || req.params.arguments.app !== 'fixture.unique' || !['marker','permission-marker','tool-error-marker'].includes(req.params.arguments.text) || req.params.arguments.exact !== true) process.exit(4);
  if (req.params.arguments.text !== 'marker') { const text = req.params.arguments.text === 'permission-marker' ? 'Accessibility permission is required. Run doctor.' : 'secret detail'; process.stdout.write(JSON.stringify({jsonrpc:'2.0',id:req.id,result:{isError:true,content:[{type:'text',text}]}})+'\\n'); return; }
  fs.writeFileSync(${JSON.stringify(sentinel)}, 'queried');
  process.stdout.write(JSON.stringify({jsonrpc:'2.0',id:req.id,result:{content:[{type:'text',text:JSON.stringify({matches:[{title:'marker'}]})}]}})+'\\n');
 } else if (req.method !== 'notifications/initialized') process.exit(3);
});
`;
  try {
    await NodeFSP.writeFile(executable, ocuScript, { mode: 0o700 });
    await NodeFSP.writeFile(helper, identityScript(false), { mode: 0o700 });
    const options = {
      pid: 123,
      bundleId: "fixture.unique",
      marker: "marker",
      identityHelper: helper,
      ocu: executable,
    };
    const refused = await runBenchmark(options);
    NodeAssert.equal(refused.rows[0].status, "not-measured");
    await NodeAssert.rejects(NodeFSP.stat(sentinel), { code: "ENOENT" });
    await NodeFSP.writeFile(helper, identityScript(true));
    const result = await runBenchmark(options);
    NodeAssert.equal(result.rows[0].status, "measured");
    NodeAssert.match(result.rows[0].task?.sha256 ?? "", /^[a-f0-9]{64}$/);
    NodeAssert.equal(await NodeFSP.readFile(sentinel, "utf8"), "queried");
    NodeAssert.equal(result.winner, null);
    const denied = await runBenchmark({ ...options, marker: "permission-marker" });
    NodeAssert.equal(denied.rows[0].status, "not-measured");
    NodeAssert.match(denied.rows[0].reason, /Accessibility permission is unavailable/);
    const failed = await runBenchmark({ ...options, marker: "tool-error-marker" });
    NodeAssert.match(failed.rows[0].reason, /OCU query returned a tool error/);
    NodeAssert.doesNotMatch(failed.rows[0].reason, /secret detail/);
  } finally {
    await NodeFSP.rm(directory, { recursive: true, force: true });
  }
});

NodeTest.test("Swift benchmark records only a single complete marker observation", async () => {
  const directory = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "benchmark-swift-"));
  const executable = NodePath.join(directory, "observer");
  const fixture = (matches: number, truncated: boolean) => `#!${process.execPath}
process.stdout.write(JSON.stringify({status:'ok',pid:Number(process.argv[2]),bundleId:process.argv[3],matches:Array.from({length:${matches}},()=>({role:'AXStaticText',text:process.argv[4]})),truncated:${truncated},visited:2}));
`;
  const options = { swift: executable, pid: 123, bundleId: "fixture.unique", marker: "qa-marker" };
  try {
    await NodeFSP.writeFile(executable, fixture(1, false), { mode: 0o700 });
    const measured = await runBenchmark(options);
    NodeAssert.equal(measured.rows[2].status, "measured");
    NodeAssert.match(measured.rows[2].task?.sha256 ?? "", /^[a-f0-9]{64}$/);
    NodeAssert.ok((measured.rows[2].task?.elapsedMs ?? -1) >= 0);
    NodeAssert.equal(measured.winner, null);
    for (const [count, truncated] of [
      [0, false],
      [2, false],
      [1, true],
    ] as const) {
      await NodeFSP.writeFile(executable, fixture(count, truncated));
      const result = await runBenchmark(options);
      NodeAssert.equal(result.rows[2].status, "not-measured");
      NodeAssert.equal(result.rows[2].task, undefined);
    }
    await NodeFSP.writeFile(
      executable,
      `#!${process.execPath}\nprocess.stdout.write(JSON.stringify({status:'unavailable',reason:'accessibility-unavailable'}));\n`,
    );
    const unavailable = await runBenchmark(options);
    NodeAssert.equal(unavailable.rows[2].status, "unavailable");
    NodeAssert.match(unavailable.rows[2].reason, /accessibility-unavailable/);
    NodeAssert.equal(unavailable.rows[2].task, undefined);
  } finally {
    await NodeFSP.rm(directory, { recursive: true, force: true });
  }
});
