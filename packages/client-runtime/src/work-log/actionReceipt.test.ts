import type { OrchestrationV2TurnItem } from "@t3tools/contracts";
import { compactDynamicToolOutput } from "@t3tools/shared/toolOutput";
import { expect, it } from "vite-plus/test";

import { actionReceiptFromToolItem } from "./actionReceipt.ts";

const receipt = { appId: "calendar", label: "Updated 3 events", undo: { id: "receipt-1" } };
const item = {
  id: "call",
  threadId: "thread",
  type: "dynamic_tool",
  toolName: "mcp__t3-code__agent_native_app_call",
  status: "completed",
  output: { structuredContent: { status: "ok", text: "Done", receipt } },
} as unknown as Extract<OrchestrationV2TurnItem, { type: "dynamic_tool" }>;

it("reads the same receipt before and after the server compacts the output", () => {
  const source = { receipt, target: { threadId: "thread", itemId: "call" }, undone: false };
  expect(actionReceiptFromToolItem(item)).toEqual(source);
  expect(
    actionReceiptFromToolItem({
      ...item,
      output: compactDynamicToolOutput(item.output),
      receiptUndone: true,
    }),
  ).toEqual({ ...source, undone: true });
});

it.each([
  { toolName: "mcp__other__update_events" },
  { status: "running" as const },
  { output: { structuredContent: { status: "ok", receipt }, isError: true } },
  { output: { structuredContent: { status: "error", receipt } } },
])("shows no receipt for another tool, an unfinished call or a failed one: %o", (change) => {
  expect(actionReceiptFromToolItem({ ...item, ...change })).toBeUndefined();
});
