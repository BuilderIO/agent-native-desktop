import * as NodeTest from "node:test";
import * as NodeAssert from "node:assert/strict";
import { validateReceipts } from "./host-receipts.ts";

const hosts = ["claude-code", "claude-desktop", "chatgpt", "codex"] as const;
const row = (host: string) => ({
  host,
  render: "link",
  calls: ["list_apps", "open_app", "task", "ask_app_readback"],
  transcript: [],
});
NodeTest.test("requires all hosts and all observed calls", () => {
  NodeAssert.equal(validateReceipts(hosts.map(row)).length, 0);
  NodeAssert.ok(validateReceipts(hosts.slice(1).map(row)).length);
  NodeAssert.ok(validateReceipts(hosts.map((host) => ({ ...row(host), calls: [] }))).length);
});
NodeTest.test("inline claims require an observed MCP App resource", () => {
  const receipts = hosts.map(row);
  receipts[0] = { ...receipts[0], render: "inline" };
  NodeAssert.ok(validateReceipts(receipts).length);
  receipts[0] = {
    ...receipts[0],
    transcript: [{ type: "mcp-app-resource", uri: "ui://app/view" }],
  } as (typeof receipts)[number];
  NodeAssert.equal(validateReceipts(receipts).length, 0);
});
