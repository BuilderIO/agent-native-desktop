import * as NodeHttp from "node:http";
import * as NodeChildProcess from "node:child_process";
import * as NodeEvents from "node:events";
import * as NodePath from "node:path";
import * as NodeReadline from "node:readline";
import * as NodeAssert from "node:assert/strict";

const pi = process.argv[2];
if (!pi) throw new Error("Pass isolated Pi binary path");
const extension = NodePath.resolve("agent-native/gateway/provider.ts");
const delay = (ms) => new Promise((r) => setTimeout(r, ms));
async function scenario(name, serve, check, args = []) {
  const requests = [],
    events = [];
  let disconnected = false;
  const server = NodeHttp.createServer(async (req, res) => {
    let body = "";
    for await (const part of req) body += part;
    requests.push(JSON.parse(body));
    res.on("close", () => {
      if (!res.writableEnded) disconnected = true;
    });
    res.writeHead(200, { "content-type": "application/x-ndjson" });
    serve(res, requests.length);
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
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
      extension,
      "--no-session",
      "--no-skills",
      "--no-prompt-templates",
      "--no-themes",
      ...args,
    ],
    {
      env: { ...process.env, T3_PROOF_GATEWAY_URL: `http://127.0.0.1:${server.address().port}/` },
      stdio: ["pipe", "pipe", "pipe"],
    },
  );
  let stderr = "";
  child.stderr.on("data", (d) => (stderr += d));
  const rl = NodeReadline.createInterface({ input: child.stdout });
  rl.on("line", (l) => {
    try {
      events.push(JSON.parse(l));
    } catch {
      stderr += l;
    }
  });
  const send = (command) => child.stdin.write(JSON.stringify(command) + "\n");
  const wait = async (predicate) => {
    const end = Date.now() + 12000;
    while (!predicate() && Date.now() < end && child.exitCode === null) await delay(20);
    if (!predicate())
      throw new Error(`${name} timed out; stderr ${stderr}; events ${JSON.stringify(events)}`);
  };
  try {
    send({ id: "prompt", type: "prompt", message: "Run fixture" });
    await check({ requests, events, send, wait, disconnected: () => disconnected });
    console.log(`PASS ${name}`);
  } finally {
    child.kill("SIGTERM");
    if (child.exitCode === null) await Promise.race([NodeEvents.once(child, "exit"), delay(3000)]);
    server.closeAllConnections();
    server.close();
    await NodeEvents.once(server, "close");
  }
}
const end = JSON.stringify({ type: "stop", reason: "end_turn" }) + "\n";
await scenario(
  "malformed JSONL fails",
  (res) => res.end("{bad}\n"),
  async ({ events, wait }) => {
    await wait(() => events.some((e) => e.type === "agent_end"));
    const msg = events.find(
      (e) => e.type === "message_end" && e.message?.role === "assistant",
    )?.message;
    NodeAssert.equal(msg?.stopReason, "error");
  },
  ["--no-tools"],
);
await scenario(
  "missing terminal fails",
  (res) => res.end('{"type":"text-delta","text":"partial"}\n'),
  async ({ events, wait }) => {
    await wait(() => events.some((e) => e.type === "agent_end"));
    const msg = events.find(
      (e) => e.type === "message_end" && e.message?.role === "assistant",
    )?.message;
    NodeAssert.equal(msg?.stopReason, "error");
    NodeAssert.match(msg.errorMessage, /without stop/);
  },
  ["--no-tools"],
);
await scenario(
  "cancel aborts gateway request",
  (res) => res.write('{"type":"text-delta","text":"partial"}\n'),
  async ({ events, send, wait, disconnected }) => {
    await wait(() =>
      events.some(
        (e) => e.type === "message_update" && e.assistantMessageEvent?.type === "text_delta",
      ),
    );
    send({ id: "abort", type: "abort" });
    await wait(() => events.some((e) => e.type === "agent_end"));
    await wait(disconnected);
    NodeAssert.equal(
      events.find((e) => e.type === "message_end" && e.message?.role === "assistant")?.message
        ?.stopReason,
      "aborted",
    );
  },
  ["--no-tools"],
);
await scenario(
  "tool call and result reach gateway",
  (res, n) => {
    if (n === 1)
      res.end(
        JSON.stringify({
          type: "tool-call",
          id: "proof-call",
          name: "read",
          input: { path: "agent-native/gateway/fixture.txt" },
        }) +
          "\n" +
          JSON.stringify({ type: "stop", reason: "tool_use" }) +
          "\n",
      );
    else res.end(JSON.stringify({ type: "text-delta", text: "finished" }) + "\n" + end);
  },
  async ({ events, requests, wait }) => {
    await wait(() => events.some((e) => e.type === "agent_end"));
    NodeAssert.equal(requests.length, 2);
    NodeAssert.ok(
      events.some(
        (e) => e.type === "tool_execution_end" && e.toolCallId === "proof-call" && !e.isError,
      ),
    );
    NodeAssert.ok(
      requests[1].messages.some(
        (m) =>
          m.role === "user" &&
          Array.isArray(m.content) &&
          m.content.some((c) => c.type === "tool_result" && c.tool_use_id === "proof-call"),
      ),
    );
  },
);
await scenario(
  "usage splits cache from total input",
  (res) =>
    res.end(
      JSON.stringify({
        type: "usage",
        inputTokens: 10,
        outputTokens: 3,
        cacheInputTokens: 2,
        cacheCreatedTokens: 1,
      }) +
        "\n" +
        end,
    ),
  async ({ events, wait }) => {
    await wait(() => events.some((e) => e.type === "agent_end"));
    const usage = events.find((e) => e.type === "message_end" && e.message?.role === "assistant")
      ?.message?.usage;
    NodeAssert.deepEqual(
      [usage.input, usage.output, usage.cacheRead, usage.cacheWrite, usage.totalTokens],
      [7, 3, 2, 1, 13],
    );
  },
  ["--no-tools"],
);
await scenario(
  "invalid usage fails",
  (res) =>
    res.end(JSON.stringify({ type: "usage", inputTokens: 1, cacheInputTokens: 2 }) + "\n" + end),
  async ({ events, wait }) => {
    await wait(() => events.some((e) => e.type === "agent_end"));
    NodeAssert.equal(
      events.find((e) => e.type === "message_end" && e.message?.role === "assistant")?.message
        ?.stopReason,
      "error",
    );
  },
  ["--no-tools"],
);
