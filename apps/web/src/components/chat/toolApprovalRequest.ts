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

export const createApprovalRefreshKey = (
  predicate = (entry: TimelineEntry) =>
    entry.kind === "work" ? appCallRefreshKey(entry.entry) : null,
) => {
  let previous: string | undefined;
  let result = "[]";
  return (entries: ReadonlyArray<TimelineEntry>, updatedAt?: string): string => {
    const last = entries.at(-1);
    const item =
      last?.kind === "work"
        ? (last.entry.projectedItem?.item ?? last.entry.structuredPayload)
        : undefined;
    const signature = JSON.stringify([
      entries.length,
      last?.id,
      item?.status ?? (last?.kind === "work" ? last.entry.toolLifecycleStatus : undefined),
      item?.updatedAt,
      updatedAt,
    ]);
    if (signature === previous) return result;
    const found: string[] = [];
    for (let index = Math.max(0, entries.length - 30); index < entries.length; index++) {
      const entry = entries[index]!;
      const trigger = predicate(entry);
      if (trigger !== null) found.push(JSON.stringify([entry.id, trigger]));
    }
    previous = signature;
    result = JSON.stringify(found);
    return result;
  };
};
