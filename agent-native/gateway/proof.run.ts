import * as NodeHttp from "node:http";
import * as NodeChildProcess from "node:child_process";
import * as NodeEvents from "node:events";
import * as NodePath from "node:path";
import * as NodeReadline from "node:readline";
import * as NodeAssert from "node:assert/strict";

const pi = process.argv[2];
if (!pi) throw new Error("Pass isolated Pi binary path");
const requests = [];
const server = NodeHttp.createServer(async (req, res) => {
  let body = "";
  for await (const part of req) body += part;
  requests.push(JSON.parse(body));
  res.writeHead(200, { "content-type": "application/x-ndjson" });
  const text = [
    '{"type":"text-delta","text":"h',
    'éllo"}\n{"type":"usage","inputTokens":10,"outputTokens":3}\n',
    '{"type":"stop","reason":"end_turn"}\n',
  ];
  for (const part of text) res.write(part);
  res.end();
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const child = NodeChildProcess.spawn(
  pi,
  [
    "--mode",
    "rpc",
    "--provider",
    "builder-proof",
    "--model",
    "fixture",
    "--extension",
    NodePath.resolve("agent-native/gateway/provider.ts"),
    "--no-session",
    "--no-tools",
    "--no-skills",
    "--no-prompt-templates",
    "--no-themes",
  ],
  {
    env: { ...process.env, T3_PROOF_GATEWAY_URL: `http://127.0.0.1:${server.address().port}/` },
    stdio: ["pipe", "pipe", "pipe"],
  },
);
let stderr = "";
child.stderr.on("data", (chunk) => {
  stderr += chunk;
});
const events = [];
const rl = NodeReadline.createInterface({ input: child.stdout });
rl.on("line", (line) => {
  try {
    events.push(JSON.parse(line));
  } catch {
    stderr += line;
  }
});
try {
  child.stdin.write(JSON.stringify({ id: "test", type: "prompt", message: "hello" }) + "\n");
  const deadline = Date.now() + 15000;
  while (
    !events.some((e) => e.type === "agent_end") &&
    Date.now() < deadline &&
    child.exitCode === null
  )
    await new Promise((r) => setTimeout(r, 50));
  NodeAssert.equal(
    requests.length,
    1,
    `Expected HTTP request; Pi stderr: ${stderr}; events: ${JSON.stringify(events)}`,
  );
  NodeAssert.equal(requests[0].model, "fixture");
  NodeAssert.ok(
    events.some(
      (e) =>
        e.type === "message_update" &&
        e.assistantMessageEvent?.type === "text_delta" &&
        e.assistantMessageEvent.delta === "héllo",
    ),
    JSON.stringify(events),
  );
  NodeAssert.ok(
    events.some((e) => e.type === "agent_end"),
    JSON.stringify(events),
  );
  console.log("PASS real Pi RPC -> custom provider -> loopback JSONL streaming");
} finally {
  child.kill("SIGTERM");
  if (child.exitCode === null)
    await Promise.race([NodeEvents.once(child, "exit"), new Promise((r) => setTimeout(r, 3000))]);
  server.close();
  await NodeEvents.once(server, "close");
}
