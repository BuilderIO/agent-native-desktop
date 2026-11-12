import type { TimelineEntry, WorkLogEntry } from "../../session-logic";

export const appCallRefreshKey = (entry: WorkLogEntry): string | null => {
  if (entry.itemType !== "dynamic_tool") return null;
  const row = entry.projectedItem;
  const item = row?.item ?? entry.structuredPayload;
  const names = [
    item?.type === "dynamic_tool" ? item.toolName : null,
    item?.title,
    entry.toolTitle,
  ];
  if (!names.some((name) => name?.toLowerCase().includes("agent_native_app_call"))) return null;
  return JSON.stringify([
    row?.sourceThreadId,
    row?.sourceItemId ?? entry.id,
    item?.status ?? entry.toolLifecycleStatus,
    item?.updatedAt,
  ]);
};

export const createApprovalRefreshCursor = (
  predicate = (entry: TimelineEntry) =>
    entry.kind === "work" ? appCallRefreshKey(entry.entry) : null,
) => {
  let thread: string | null = null;
  let scannedCount = 0;
  let firstId: string | undefined;
  const found = new Map<string, string>();
  return (threadKey: string | null, entries: ReadonlyArray<TimelineEntry>): string => {
    if (thread !== threadKey || entries.length < scannedCount || entries[0]?.id !== firstId) {
      scannedCount = 0;
      found.clear();
    }
    for (let index = Math.max(0, scannedCount - 30); index < entries.length; index++) {
      const entry = entries[index]!;
      const trigger = predicate(entry);
      if (trigger === null) found.delete(entry.id);
      else found.set(entry.id, trigger);
    }
    thread = threadKey;
    scannedCount = entries.length;
    firstId = entries[0]?.id;
    return JSON.stringify([...found.values()]);
  };
};
