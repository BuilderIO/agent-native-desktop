import {
  receiptUndosByEntryId,
  type ReceiptTimelineFact,
  type ReceiptUndo,
} from "@t3tools/client-runtime/work-log/action-receipt";

import type { ThreadFeedEntry, ThreadFeedLatestRun } from "../../lib/threadActivity";

export function feedReceiptUndos(
  feed: ReadonlyArray<ThreadFeedEntry>,
  latestRun: ThreadFeedLatestRun | null,
): ReadonlyMap<string, ReceiptUndo> {
  return receiptUndosByEntryId(
    feed.flatMap((entry): ReceiptTimelineFact[] => {
      if (entry.type === "action-receipt") {
        return [{ type: "receipt", id: entry.id, runId: entry.runId, receipt: entry.receipt }];
      }
      if (entry.type !== "message") return [];
      const { id, role, text, runId, streaming } = entry.message;
      return role === "user"
        ? [{ type: "user", text }]
        : [{ type: "reply", id, runId: runId ?? null, streaming }];
    }),
    latestRun,
  );
}
