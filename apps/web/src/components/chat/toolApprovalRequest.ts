import { toolOutputNeedsApproval } from "@t3tools/shared/toolOutput";
import type { TimelineEntry } from "../../session-logic";

export const approvalRequestFromToolData = toolOutputNeedsApproval;

export const approvalRefreshKey = (entries: ReadonlyArray<TimelineEntry>): string =>
  JSON.stringify(
    entries.flatMap((entry) => {
      if (entry.kind !== "work" || entry.entry.itemType !== "dynamic_tool") return [];
      const item = entry.entry.projectedItem;
      return approvalRequestFromToolData(
        entry.entry.toolData ?? (item?.item.type === "dynamic_tool" ? item.item.output : undefined),
      )
        ? [[item?.sourceThreadId, item?.sourceItemId ?? entry.id, item?.item.updatedAt]]
        : [];
    }),
  );
