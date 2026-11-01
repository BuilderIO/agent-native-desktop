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
