import { compactDynamicToolOutput } from "@t3tools/shared/toolOutput";
import { describe, expect, it } from "vite-plus/test";

import {
  actionReceiptFromToolItem,
  receiptUndosByEntryId,
  type ReceiptTimelineFact,
} from "./actionReceipt.ts";

const receipt = (prompt: string, label = "Updated 3 events") => ({
  appId: "calendar",
  label,
  undo: { prompt },
});

describe("actionReceiptFromToolItem", () => {
  const item = {
    toolName: "mcp__t3-code__agent_native_app_call",
    status: "completed",
    output: { structuredContent: { status: "ok", text: "Done", receipt: receipt("Undo it") } },
  };

  it("reads the same receipt before and after the server compacts the output", () => {
    expect(actionReceiptFromToolItem(item)).toEqual(receipt("Undo it"));
    expect(
      actionReceiptFromToolItem({ ...item, output: compactDynamicToolOutput(item.output) }),
    ).toEqual(receipt("Undo it"));
  });

  it("ignores other tools, unfinished calls and failed calls", () => {
    for (const change of [
      { toolName: "mcp__other__update_events" },
      { status: "running" },
      { output: { ...item.output, isError: true } },
      { output: { structuredContent: { status: "error", receipt: receipt("Undo it") } } },
    ]) {
      expect(actionReceiptFromToolItem({ ...item, ...change })).toBeUndefined();
    }
  });
});

describe("receiptUndosByEntryId", () => {
  const changed: ReceiptTimelineFact[] = [
    { type: "user", text: "Move my meetings" },
    { type: "receipt", id: "receipt", runId: "run-1", receipt: receipt("Move them back") },
  ];
  const done: ReceiptTimelineFact = { type: "reply", id: "done", runId: "run-1", streaming: false };
  const asked: ReceiptTimelineFact = { type: "user", text: "Move them back" };
  const answer: ReceiptTimelineFact = {
    type: "reply",
    id: "answer",
    runId: "run-2",
    streaming: false,
  };
  const run = (status: "running" | "completed" | "failed") => ({ runId: "run-2", status });

  it("moves Undo from the receipt to the reply, as one request for the whole run", () => {
    expect([...receiptUndosByEntryId(changed, null).keys()]).toEqual(["receipt"]);
    const second: ReceiptTimelineFact = {
      type: "receipt",
      id: "second",
      runId: "run-1",
      receipt: receipt("Delete the new event"),
    };
    expect([...receiptUndosByEntryId([...changed, second, done], null)]).toEqual([
      ["done", { prompt: "Delete the new event\nMove them back", state: "available" }],
    ]);
  });

  it("offers no Undo for a receipt outside a run", () => {
    const runless: ReceiptTimelineFact = {
      type: "receipt",
      id: "runless",
      runId: null,
      receipt: receipt("Move them back"),
    };
    expect(receiptUndosByEntryId([runless], null).size).toBe(0);
  });

  it("is undone only when the run that answers the request completes", () => {
    const state = (facts: ReceiptTimelineFact[], latestRun: ReturnType<typeof run> | null) =>
      receiptUndosByEntryId([...changed, done, ...facts], latestRun).get("done")?.state;
    expect(state([], null)).toBe("available");
    expect(state([asked], run("running"))).toBe("requested");
    expect(state([asked, answer], run("running"))).toBe("requested");
    expect(state([asked, answer], run("completed"))).toBe("undone");
    expect(state([asked, answer], run("failed"))).toBe("available");
    expect(state([asked, { type: "user", text: "Never mind" }, answer], run("completed"))).toBe(
      "available",
    );
  });
});
