import {
  receiptUndosByEntryId,
  type ReceiptTimelineFact,
  type ReceiptUndo,
} from "@t3tools/client-runtime/work-log/action-receipt";

import type { TimelineEntry } from "../../session-logic";

export function timelineReceiptUndos(
  entries: ReadonlyArray<TimelineEntry>,
  latestRun: Parameters<typeof receiptUndosByEntryId>[1],
): ReadonlyMap<string, ReceiptUndo> {
  return receiptUndosByEntryId(
    entries.flatMap((entry): ReceiptTimelineFact[] => {
      if (entry.kind === "action-receipt") {
        return [{ type: "receipt", id: entry.id, runId: entry.runId, receipt: entry.receipt }];
      }
      if (entry.kind !== "message") return [];
      const { id, role, text, runId, streaming } = entry.message;
      return role === "user"
        ? [{ type: "user", text }]
        : role === "assistant"
          ? [{ type: "reply", id, runId: runId ?? null, streaming: streaming === true }]
          : [];
    }),
    latestRun,
  );
}
