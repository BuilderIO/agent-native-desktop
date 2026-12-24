// Stand-in AI for checking questions. Answers only on 127.0.0.1, forwards nothing and runs
// nothing. The user message "case N" returns the one prepared tool call N. Everything else gets
// "Okay.". All content is made up. The log holds times, a count and offered tool names only.
// node question-ai.mjs <new log file> [port]
import { appendFileSync } from "node:fs";
import { createServer } from "node:http";

const [log, port = "4899"] = process.argv.slice(2);
if (!log) throw new Error("Usage: node question-ai.mjs <new log file> [port]");

const MOD = process.env.TEST_MOD ?? "photocraft:made-up";
const LATE_MS = Number(process.env.TEST_LATE_MS ?? 8_000);
const event = { operation: "delete", eventId: "made-up", title: "Test text" };
const CASES = {
  1: { tool: "app_remove_mod", args: { app: "photocraft", mods: [MOD] } },
  2: { tool: "agent_native_app_open", args: { app: "photocraft" } },
  3: {
    tool: "agent_native_app_open",
    args: { app: "mail", navigate: { threadId: "made-up", compose: "reply", body: "Test text" } },
  },
  4: { tool: "agent_native_app_open", args: { app: "mail", type: "x".repeat(600) } },
  5: {
    tool: "agent_native_app_call",
    args: { app: "calendar", tool: "manage-event", arguments: event },
  },
  6: { tool: "agent_native_app_call", args: { tool: "manage-event", arguments: event } },
  7: { tool: "app_remove_mod", args: { app: "photocraft", mods: [MOD], unknown: "Test text" } },
  // The same full name from a second server, see the plan.
  8: { tool: "app_remove_mod", args: { app: "photocraft", mods: [MOD] } },
  9: { tool: "app_install_mod", args: { app: "photocraft", mods: [MOD] }, late: true },
};

let count = 0;
const textOf = (content) =>
  typeof content === "string"
    ? content
    : Array.isArray(content)
      ? content.map((part) => part?.text ?? "").join(" ")
      : "";

function decide(body) {
  const last = body.messages?.at(-1);
  const found = last?.role === "user" && textOf(last.content).match(/\bcase ([1-9])\b/);
  const wanted = found && CASES[found[1]];
  const names = (body.tools ?? []).map((tool) => tool?.function?.name ?? "");
  // Naming the chat is a request without tools.
  if (!wanted || names.length === 0) return { text: "Okay." };
  const name = names.find((entry) => entry === wanted.tool || entry.endsWith("_" + wanted.tool));
  return name ? { ...wanted, name } : { text: `${wanted.tool} is not offered.` };
}

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function answer(response, body) {
  const model = body.model ?? "standin-1";
  const reply = decide(body);
  const base = { id: "standin", object: "chat.completion.chunk", created: 0, model };
  response.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" });
  const chunk = (delta, finish_reason = null) =>
    response.write(
      `data: ${JSON.stringify({ ...base, choices: [{ index: 0, delta, finish_reason }] })}\n\n`,
    );
  if (!reply.name) {
    chunk({ role: "assistant", content: reply.text });
    chunk({}, "stop");
  } else {
    const id = `call_${++count}`;
    chunk({
      role: "assistant",
      tool_calls: [
        { index: 0, id, type: "function", function: { name: reply.name, arguments: "" } },
      ],
    });
    if (reply.late) await wait(LATE_MS);
    chunk({ tool_calls: [{ index: 0, function: { arguments: JSON.stringify(reply.args) } }] });
    chunk({}, "tool_calls");
  }
  response.end("data: [DONE]\n\n");
}

createServer((request, response) => {
  const chunks = [];
  request.on("data", (data) => chunks.push(data));
  request.on("end", () => {
    const json = (status, value) => {
      response.writeHead(status, { "content-type": "application/json" });
      response.end(JSON.stringify(value));
    };
    let body = {};
    try {
      body = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
    } catch {
      return json(400, { error: { message: "Not JSON" } });
    }
    const names = (body.tools ?? []).map((tool) => tool?.function?.name);
    appendFileSync(log, `${new Date().toISOString()} ${request.url} tools=[${names.join(",")}]\n`);
    if (request.url === "/v1/models")
      return json(200, { object: "list", data: [{ id: "standin-1", object: "model" }] });
    if (request.url !== "/v1/chat/completions" || !body.stream)
      return json(404, { error: { message: "Not prepared" } });
    void answer(response, body);
  });
}).listen(Number(port), "127.0.0.1", () => console.log(`Question AI on 127.0.0.1:${port}`));
