import { spawn } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
const dir = new URL(".", import.meta.url).pathname;
const work = "/tmp/standin-work";
mkdirSync(work, { recursive: true });
const own = ["app_remove_mod", "app_install_mod", "agent_native_app_open", "agent_native_app_call"];
const mcp = (names) => ({
  type: "local",
  command: ["node", dir + "tools.mjs", ...names],
  enabled: true,
});
writeFileSync(
  work + "/opencode.json",
  JSON.stringify({
    model: "standin/standin-1",
    small_model: "standin/standin-1",
    share: "disabled",
    autoupdate: false,
    permission: { "*": "ask" },
    provider: {
      standin: {
        npm: "@ai-sdk/openai-compatible",
        name: "Stand-in",
        options: { baseURL: "http://127.0.0.1:4899/v1", apiKey: "made-up" },
        models: { "standin-1": { name: "Stand-in 1", tool_call: true } },
      },
    },
    mcp: { "t3-code": mcp(own) },
  }),
);
const ai = spawn("node", [dir + "question-ai.mjs", "/tmp/ai.log"], { stdio: "inherit" });
const server = spawn("opencode", ["serve", "--port", "4096"], { cwd: work, stdio: "inherit" });
const base = "http://127.0.0.1:4096";
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const api = async (path, body) => {
  const response = await fetch(base + path, {
    ...(body && {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    }),
  });
  const text = await response.text();
  if (!response.ok) throw new Error(path + " " + response.status + " " + text.slice(0, 300));
  return text ? JSON.parse(text) : undefined;
};
for (let i = 0; i < 120; i++) {
  try {
    await api("/config/providers");
    break;
  } catch {
    await wait(500);
  }
}
const { providers } = await api("/config/providers");
console.log("MODELS", JSON.stringify(providers.map((p) => [p.id, Object.keys(p.models)])));
console.log("MCP", JSON.stringify(await api("/mcp")));
let started = Date.now();
const say = (...parts) => console.log(`+${((Date.now() - started) / 1000).toFixed(1)}s`, ...parts);
let idle = () => {};
void (async () => {
  const events = await fetch(base + "/event");
  let rest = "";
  for await (const data of events.body.pipeThrough(new TextDecoderStream())) {
    rest += data;
    const lines = rest.split("\n");
    rest = lines.pop();
    for (const line of lines) {
      if (!line.startsWith("data:")) continue;
      const { type, properties } = JSON.parse(line.slice(5));
      const part = properties?.part;
      if (type === "message.part.updated" && part?.type === "tool")
        say("CALL", part.tool, part.state.status, JSON.stringify(part.state.input).slice(0, 160));
      if (type === "message.part.updated" && part?.type === "text") say("TEXT", part.text);
      if (type.startsWith("permission."))
        say(type, properties.permission ?? "", JSON.stringify(properties.patterns ?? properties.reply));
      if (type === "permission.asked")
        setTimeout(
          () => void api(`/permission/${properties.id}/reply`, { reply: "reject" }).catch(console.log),
          1_000,
        );
      if (type === "session.idle") idle();
    }
  }
})();
await wait(1_000);
for (const number of [1, 2, 3, 4, 5, 6, 7, 9]) {
  const session = await api("/session", { title: "case" });
  const done = new Promise((resolve) => (idle = resolve));
  started = Date.now();
  console.log("CASE", number);
  await api(`/session/${session.id}/prompt_async`, {
    model: { providerID: "standin", modelID: "standin-1" },
    parts: [{ type: "text", text: "case " + number }],
  });
  await Promise.race([done, wait(40_000).then(() => say("NOT IDLE"))]);
}
console.log(readFileSync("/tmp/ai.log", "utf8").split("\n").slice(0, 3).join("\n"));
server.kill();
ai.kill();
process.exit(0);
