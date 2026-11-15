import * as NodeReadline from "node:readline";
NodeReadline.createInterface({ input: process.stdin }).on("line", (line) => {
  const m = JSON.parse(line);
  if (!m.id) return;
  if (m.method === "tools/call" && m.params.name === "exit") process.exit(1);
  if (m.method === "tools/call" && m.params.name === "wait") return;
  const result =
    m.method === "initialize"
      ? { protocolVersion: "2025-03-26" }
      : m.method === "tools/list"
        ? {
            tools: [
              "list_pages",
              "take_snapshot",
              "take_screenshot",
              "click",
              "fill",
              "press_key",
              "navigate_page",
            ].map((name) => ({ name })),
          }
        : { content: [{ type: "text", text: "page" }] };
  process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: m.id, result }) + "\n");
});
