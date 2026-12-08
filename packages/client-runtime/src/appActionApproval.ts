import type { AppActionApprovalSummary } from "@t3tools/contracts";

export {
  describeAppActionApproval,
  describeAppTool,
  hasUnzonedEventTime,
  hidesSentText,
  isMailSend,
  mailSendSchedule,
  needsReviewNotice,
  reachesPeople,
  readMailNotice,
  unlistedEvents,
  visibleText,
  type MailNotice,
} from "@t3tools/shared/appActionApproval";

export const appActionApprovalMessage = (
  decision: "approve" | "deny",
  tool: string,
  app: string,
) =>
  decision === "approve"
    ? `Approved ${tool} in ${app}. Run it again now with the same arguments.`
    : `Denied ${tool} in ${app}. Do not run it.`;

export const parseAppActionApprovalMessage = (text: string) => {
  const match =
    /^(Approved|Denied) ([\s\S]*?) in ([\s\S]*)\. (?:Run it again now with the same arguments\.|Do not run it\.)$/.exec(
      text,
    );
  if (!match) return null;
  const decision = match[1] === "Approved" ? "approve" : "deny";
  const tool = match[2]!;
  const app = match[3]!;
  return appActionApprovalMessage(decision, tool, app) === text ? { decision, tool, app } : null;
};

interface ApprovalToolItem {
  readonly type: string;
  readonly toolName?: string | null | undefined;
  readonly title?: string | null | undefined;
  readonly status?: string | undefined;
  readonly updatedAt?: unknown;
}

interface ApprovalProjectedItem {
  readonly sourceThreadId: string;
  readonly sourceItemId: string;
  readonly item: ApprovalToolItem;
}

interface ApprovalWorkEntry {
  readonly id?: string | undefined;
  readonly itemType?: string | undefined;
  readonly projectedItem?: ApprovalProjectedItem | undefined;
  readonly structuredPayload?: ApprovalToolItem | undefined;
  readonly toolTitle?: string | undefined;
  readonly toolLifecycleStatus?: string | undefined;
}

export interface ApprovalRefreshEntry {
  readonly id: string;
  readonly entry?: ApprovalWorkEntry | undefined;
}

export const approvalEntryFromProjectedItem = (
  row: ApprovalProjectedItem,
): ApprovalRefreshEntry => ({
  id: JSON.stringify([row.sourceThreadId, row.sourceItemId]),
  entry: { itemType: row.item.type, projectedItem: row },
});

export const appCallRefreshKey = (entry: ApprovalWorkEntry): string | null => {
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

export const createApprovalRefreshKey = <Entry>(
  readEntry: (entry: Entry) => ApprovalRefreshEntry,
  predicate = (entry: Entry) => {
    const work = readEntry(entry).entry;
    return work === undefined ? null : appCallRefreshKey(work);
  },
) => {
  let previous: string | undefined;
  let previousEntries: ReadonlyArray<Entry> | undefined;
  const inFlight = new Map<string, number>();
  let result = "[]";
  return (entries: ReadonlyArray<Entry>, updatedAt?: string): string => {
    const lastRow = entries.at(-1);
    const last = lastRow === undefined ? undefined : readEntry(lastRow);
    const item = last?.entry?.projectedItem?.item ?? last?.entry?.structuredPayload;
    const signature = JSON.stringify([
      entries.length,
      last?.id,
      item?.status ?? last?.entry?.toolLifecycleStatus,
      item?.updatedAt,
      updatedAt,
    ]);
    if (signature === previous && (inFlight.size === 0 || entries === previousEntries))
      return result;
    const found: string[] = [];
    const tailStart = Math.max(0, entries.length - 30);
    const visit = (row: Entry, index: number) => {
      const entry = readEntry(row);
      const trigger = predicate(row);
      if (trigger !== null) found.push(JSON.stringify([entry.id, trigger]));
      const item = entry.entry?.projectedItem?.item ?? entry.entry?.structuredPayload;
      const status = item?.status ?? entry.entry?.toolLifecycleStatus;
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
      if (entry === undefined || readEntry(entry).id !== id) inFlight.delete(id);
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

export const visibleAppActionApprovals = (
  approvals: ReadonlyArray<AppActionApprovalSummary> | undefined,
) => approvals?.filter((approval) => !approval.preCleared) ?? [];
