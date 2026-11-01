#!/usr/bin/env node
const readline = require("node:readline");
const safe =
  process.env.OPEN_COMPUTER_USE_DISABLE_APP_AGENT_PROXY === "1" &&
  process.env.OPEN_COMPUTER_USE_VISUAL_CURSOR === "off" &&
  process.env.OPEN_COMPUTER_USE_ACTION_READ_BACK === "0";
readline.createInterface({ input: process.stdin }).on("line", (line) => {
  const request = JSON.parse(line);
  if (!request.id) return;
  if (request.params?.arguments?.hang) return;
  const result =
    request.method === "initialize"
      ? { protocolVersion: "2025-03-26" }
      : request.method === "tools/list"
        ? { tools: [{ name: "list_apps" }] }
        : { safe, name: request.params.name };
  process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: request.id, result }) + "\n");
});
