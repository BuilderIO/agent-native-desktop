import { assert, it } from "@effect/vitest";

import { checkHermesEngine } from "./hermesEngine.ts";

// A stand-in for `hermes acp`: it speaks the same JSON-RPC lines, and MODE picks how the turn ends.
const FAKE_ACP_AGENT = `
const readline = require("node:readline");
const mode = process.env.MODE;
if (mode === "exit") process.exit(3);
const send = (message) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...message }) + "\\n");
const say = (text) =>
  send({
    method: "session/update",
    params: { sessionId: "s1", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text } } },
  });
let switched = null;
let servers = [];
readline.createInterface({ input: process.stdin }).on("line", (line) => {
  const message = JSON.parse(line);
  if (message.method === "session/set_model") {
    switched = message.params.modelId;
    if (mode === "rejectModel") return send({ id: message.id, error: { code: -32602, message: "no provider serves that model" } });
    return send({ id: message.id, result: {} });
  }
  if (message.method === "initialize") return send({ id: message.id, result: { protocolVersion: 1 } });
  if (message.method === "session/new") servers = message.params.mcpServers;
  if (message.method === "session/new") return send({ id: message.id, result: { sessionId: "s1" } });
  if (message.method !== "session/prompt" || mode === "hang") return;
  if (mode === "reply") {
    say("OK");
    return send({ id: message.id, result: { stopReason: "end_turn" } });
  }
  if (mode === "tool") {
    send({
      method: "session/update",
      params: { sessionId: "s1", update: { sessionUpdate: "tool_call", toolCallId: "t1", title: "share_card" } },
    });
    say("DONE " + JSON.stringify({ prompt: message.params.prompt[0].text, servers: servers.length }));
    return send({ id: message.id, result: { stopReason: "end_turn" } });
  }
  if (mode === "replyIfSwitched" && switched === "anthropic:claude-sonnet-5-5") {
    say("OK");
    return send({ id: message.id, result: { stopReason: "end_turn" } });
  }
  if (mode === "needsProvider" || mode === "replyIfSwitched" || mode === "rejectModel") {
    say("⚠ Hermes is not connected to any AI provider. Run hermes setup.");
    return send({ id: message.id, error: { code: -32000, message: "admitted_turn_failed" } });
  }
  if (mode === "needsProviderQuietEnd") {
    say("Hermes is not connected to any AI provider.");
    return send({ id: message.id, result: { stopReason: "end_turn" } });
  }
  return send({ id: message.id, result: { stopReason: "end_turn" } });
});
`;

const check = (mode: string, model?: string, timeoutMs = 15_000) =>
  checkHermesEngine({
    ...(model === undefined ? {} : { model }),
    command: process.execPath,
    args: ["-e", FAKE_ACP_AGENT],
    cwd: process.cwd(),
    env: { ...process.env, MODE: mode },
    timeoutMs,
  });

it("counts Hermes as replying only when a prompt gets text back", async () => {
  assert.deepStrictEqual(await check("reply"), { state: "replying", reply: "OK", toolCalls: 0 });
});

it("tells a Hermes with no model provider apart from a broken one", async () => {
  const failedTurn = await check("needsProvider");
  assert.strictEqual(failedTurn.state, "needsProvider");
  // Hermes can also end the turn cleanly after the warning; that is still not a reply.
  assert.strictEqual((await check("needsProviderQuietEnd")).state, "needsProvider");
});

it("does not call a turn that ended without text a reply", async () => {
  const result = await check("empty");
  assert.strictEqual(result.state, "failing");
});

it("reports a Hermes that exits or never answers as failing, not as absent", async () => {
  assert.strictEqual((await check("exit")).state, "failing");
  const hung = await check("hang", undefined, 400);
  assert.deepStrictEqual(hung, { state: "failing", detail: "Hermes did not answer in time." });
});

it("reports a command that cannot start as failing", async () => {
  const result = await checkHermesEngine({
    command: "/nonexistent/hermes",
    cwd: process.cwd(),
    timeoutMs: 5_000,
  });
  assert.strictEqual(result.state, "failing");
});

it("switches to the requested model before it asks for a reply", async () => {
  assert.strictEqual((await check("replyIfSwitched")).state, "needsProvider");
  assert.deepStrictEqual(await check("replyIfSwitched", "anthropic:claude-sonnet-5-5"), {
    state: "replying",
    reply: "OK",
    toolCalls: 0,
  });
});

it("reports a model Hermes refuses instead of asking anyway", async () => {
  const result = await check("rejectModel", "anthropic:nope");
  assert.strictEqual(result.state, "failing");
  assert.include(result.state === "failing" ? result.detail : "", "no provider serves that model");
});

it("sends a custom prompt and MCP servers, and counts the tools Hermes ran", async () => {
  const result = await checkHermesEngine({
    command: process.execPath,
    args: ["-e", FAKE_ACP_AGENT],
    cwd: process.cwd(),
    env: { ...process.env, MODE: "tool" },
    prompt: "use the tool",
    mcpServers: [{ type: "http", name: "smoke", url: "http://127.0.0.1:1/mcp", headers: [] }],
    timeoutMs: 15_000,
  });
  assert.deepStrictEqual(result, {
    state: "replying",
    reply: 'DONE {"prompt":"use the tool","servers":1}',
    toolCalls: 1,
  });
});
