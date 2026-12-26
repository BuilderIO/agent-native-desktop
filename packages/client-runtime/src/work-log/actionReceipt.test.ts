import { RunId, ThreadId, TurnItemId } from "@t3tools/contracts/baseSchemas";
import { type OrchestrationV2TurnItem } from "@t3tools/contracts/orchestrationV2";
import { describeAppTool } from "@t3tools/shared/appActionApproval";
import { compactDynamicToolOutput, mcpToolResultOutput } from "@t3tools/shared/toolOutput";
import { expect, it } from "vite-plus/test";

import {
  actionReceiptFromToolItem,
  actionReceiptGroupCopy,
  groupActionReceipts,
  type ReceiptRow,
} from "./actionReceipt.ts";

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

it("shows the same receipt, suggestion and outcome when the payload is only in structured", () => {
  const suggest = { label: "Add a follow-up?", prompt: "Add a follow-up" };
  const structured = { events: [{ id: "event-1" }, { id: "event-2" }], receipt };
  const result = (text: string) => ({ status: "ok", text, structured, receipt, suggest });
  const providerOutputs = (value: ReturnType<typeof result>) => {
    const content = [{ type: "text", text: JSON.stringify(value) }];
    return [
      mcpToolResultOutput({ content, structuredContent: value }), // Claude and Codex
      { content, structuredContent: value }, // Pi
      { content }, // Pi, when the structured copy is over its stored limit
    ];
  };
  const shown = (output: unknown) => ({
    receipt: actionReceiptFromToolItem({ ...item, output })?.receipt,
    compact: compactDynamicToolOutput(output),
    described: describeAppTool(
      item.toolName,
      { app: "calendar", tool: "list-events" },
      output,
      "completed",
    ),
  });
  const before = providerOutputs(result(JSON.stringify(structured))).map(shown);
  expect(providerOutputs(result("")).map(shown)).toEqual(before);
  for (const view of before) {
    expect(view.receipt).toEqual(receipt);
    expect(view.compact?.suggest).toEqual(suggest);
  }
  expect(before.slice(0, 2).map((view) => view.described?.outcome)).toEqual([
    "2 results",
    "2 results",
  ]);
});

it.each([
  {
    label: "Updated 3 events",
    notes: true,
    calls: [
      {
        label: "Answered an invitation",
        input: { tool: "rsvp-event", arguments: { response: "declined" } },
      },
      { label: 'Declined "Team lunch"' },
      { label: 'Moved "Sync"' },
    ],
  },
  {
    label: "Added 3 focus blocks",
    calls: [
      { label: "Added a focus block" },
      { label: 'Created "Focus time"' },
      { label: "Focus block on Friday", input: { tool: "create-event" } },
    ],
  },
  {
    label: "Added 2 events",
    calls: [
      { label: "Added a focus block" },
      { label: "Team lunch", input: { tool: "manage-event", arguments: { operation: "create" } } },
    ],
  },
])("summarizes a Calendar receipt group as $label", ({ label, calls, notes }) => {
  const sources = calls.map((call, index) =>
    actionReceiptFromToolItem({
      ...item,
      id: TurnItemId.make(`call-${index}`),
      input: "input" in call ? call.input : undefined,
      output: { structuredContent: { status: "ok", receipt: { ...receipt, label: call.label } } },
    })!,
  );
  expect(actionReceiptGroupCopy(sources, "Calendar")).toEqual({
    label,
    ...(notes
      ? {
          undoNotice: "Undo restores the RSVP. Any email already sent to the organizer stays sent.",
        }
      : {}),
  });
});

it.each([
  { toolName: "mcp__other__update_events" },
  { status: "running" as const },
  { output: { structuredContent: { status: "ok", receipt }, isError: true } },
  { output: { structuredContent: { status: "error", receipt } } },
])("shows no receipt for another tool, an unfinished call or a failed one: %o", (change) => {
  expect(actionReceiptFromToolItem({ ...item, ...change })).toBeUndefined();
});

it("groups consecutive direct receipts in the same app and run across tool activity", () => {
  const source = (
    id: string,
    appId = "calendar",
    run = "one",
    undo: ReceiptRow["receipt"]["undo"] = { id },
  ) => ({
    receipt: { label: id, appId, undo },
    target: { threadId: ThreadId.make("thread"), itemId: TurnItemId.make(id) },
    undone: false,
    runId: RunId.make(run),
  });
  const first = source("one");
  const second = { ...source("two"), undone: true };
  const activity = { work: "Agent called Calendar" };
  const mail = source("three", "mail");
  const calendar = source("four");
  const prompt = source("five", "calendar", "one", { prompt: "Move the event back" });
  const afterPrompt = source("six");
  const nextRun = source("seven", "calendar", "two");
  const otherThread = {
    ...source("eight", "calendar", "two"),
    target: { threadId: ThreadId.make("fork"), itemId: TurnItemId.make("eight") },
  };
  expect(
    groupActionReceipts(
      [first, activity, second, mail, calendar, prompt, afterPrompt, nextRun, otherThread],
      (entry) => ("work" in entry ? null : entry),
    ),
  ).toEqual([
    { ...first, additionalReceipts: [second] },
    activity,
    mail,
    calendar,
    prompt,
    afterPrompt,
    nextRun,
    otherThread,
  ]);
});
