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

const refreshKeys = new WeakMap<ReadonlyArray<TimelineEntry>, string>();

export const approvalRefreshKey = (entries: ReadonlyArray<TimelineEntry>): string => {
  const cached = refreshKeys.get(entries);
  if (cached !== undefined) return cached;
  const key = JSON.stringify(
    entries.flatMap((entry) => {
      const trigger = entry.kind === "work" ? appCallRefreshKey(entry.entry) : null;
      return trigger === null ? [] : [trigger];
    }),
  );
  refreshKeys.set(entries, key);
  return key;
};
