import { test } from "node:test";
import { strict as assert } from "node:assert";
import { validateReceipts } from "./host-receipts.ts";

const hosts = ["claude-code", "claude-desktop", "chatgpt", "codex"] as const;
const row = (host: string) => ({ host, render: "link", calls: ["list_apps", "open_app", "task", "ask_app_readback"], transcript: [] });
test("requires all hosts and all observed calls", () => {
  assert.equal(validateReceipts(hosts.map(row)).length, 0);
  assert.ok(validateReceipts(hosts.slice(1).map(row)).length);
  assert.ok(validateReceipts(hosts.map((host) => ({ ...row(host), calls: [] }))).length);
});
test("inline claims require an observed MCP App resource", () => {
  const receipts = hosts.map(row);
  receipts[0] = { ...receipts[0], render: "inline" };
  assert.ok(validateReceipts(receipts).length);
  receipts[0] = { ...receipts[0], transcript: [{ type: "mcp-app-resource", uri: "ui://app/view" }] } as typeof receipts[number];
  assert.equal(validateReceipts(receipts).length, 0);
});
