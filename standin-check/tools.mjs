// A made-up MCP server on stdio. Its tools do nothing.
import { createInterface } from "node:readline";
const names = process.argv.slice(2);
const send = (id, result) =>
  process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id, result }) + "\n");
createInterface({ input: process.stdin }).on("line", (line) => {
  const { id, method, params } = JSON.parse(line);
  if (id === undefined) return;
  if (method === "initialize")
    return send(id, {
      protocolVersion: params.protocolVersion,
      capabilities: { tools: {} },
      serverInfo: { name: "made-up", version: "1" },
    });
  if (method === "tools/list")
    return send(id, {
      tools: names.map((name) => ({
        name,
        description: name,
        inputSchema: { type: "object", properties: {}, additionalProperties: true },
      })),
    });
  if (method === "tools/call") return send(id, { content: [{ type: "text", text: "RAN" }] });
  send(id, {});
});
