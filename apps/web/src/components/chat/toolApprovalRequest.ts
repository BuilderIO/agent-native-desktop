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
  let previousEntries: ReadonlyArray<TimelineEntry> | undefined;
  const inFlight = new Map<string, number>();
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
    if (signature === previous && (inFlight.size === 0 || entries === previousEntries))
      return result;
    const found: string[] = [];
    const tailStart = Math.max(0, entries.length - 30);
    const visit = (entry: TimelineEntry, index: number) => {
      const trigger = predicate(entry);
      if (trigger !== null) found.push(JSON.stringify([entry.id, trigger]));
      const item =
        entry.kind === "work"
          ? (entry.entry.projectedItem?.item ?? entry.entry.structuredPayload)
          : undefined;
      const status =
        item?.status ?? (entry.kind === "work" ? entry.entry.toolLifecycleStatus : undefined);
      if (
        trigger !== null &&
        (status === "pending" ||
          status === "running" ||
          status === "waiting" ||
          status === "inProgress")
      ) {
        if (inFlight.size < 20 || inFlight.has(entry.id)) inFlight.set(entry.id, index);
      } else inFlight.delete(entry.id);
    };
    for (const [id, index] of inFlight) {
      const entry = entries[index];
      if (entry?.id !== id) inFlight.delete(id);
      else if (index < tailStart) visit(entry, index);
    }
    for (let index = tailStart; index < entries.length; index++) {
      visit(entries[index]!, index);
    }
    previous = signature;
    previousEntries = inFlight.size > 0 ? entries : undefined;
    result = JSON.stringify(found);
    return result;
  };
};
