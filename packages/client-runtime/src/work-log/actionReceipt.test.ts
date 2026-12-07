import { RunId, ThreadId, TurnItemId, type OrchestrationV2TurnItem } from "@t3tools/contracts";
import { compactDynamicToolOutput } from "@t3tools/shared/toolOutput";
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
