import type { AppActionApprovalSummary } from "@t3tools/contracts";

export { describeAppActionApproval } from "@t3tools/shared/appActionApproval";

export const appActionApprovalMessage = (
  decision: "approve" | "deny",
  tool: string,
  app: string,
) =>
  decision === "approve"
    ? `Approved ${tool} in ${app}. Run it again now with the same arguments.`
    : `Denied ${tool} in ${app}. Do not run it.`;

const appToolNames = /(?:^|[.\s_])agent_native_(apps|app_tools|tool_search|app_call|app_open)$/;

const appToolReadVerbs = new Map([
  ["list", "Listed"],
  ["get", "Got"],
  ["search", "Searched"],
  ["find", "Found"],
  ["count", "Counted"],
  ["read", "Read"],
  ["view", "Viewed"],
]);

// Read only data properties: summaries must neither execute getters nor walk result bodies.
const appToolField = (value: unknown, key: string): unknown => {
  try {
    return typeof value === "object" && value !== null
      ? Object.getOwnPropertyDescriptor(value, key)?.value
      : undefined;
  } catch {
    return undefined;
  }
};
const appToolText = (value: unknown, limit = 160) => {
  if (typeof value !== "string") return "";
  const text = shortText(value.slice(0, limit * 2), limit);
  return /^[{[]/.test(text) ? "" : text;
};
const appToolArray = (value: unknown): value is unknown[] => {
  try {
    return Array.isArray(value);
  } catch {
    return false;
  }
};

function appToolOutcome(output: unknown, status: string | undefined): string | null {
  const result = appToolField(output, "structuredContent") ?? output;
  const resultStatus = appToolField(result, "status");
  if (resultStatus === "needs_approval" || resultStatus === "held") {
    return appToolField(result, "kind") === "action" || resultStatus === "held"
      ? "Waiting for the app's review"
      : "Waiting for your approval";
  }
  if (
    resultStatus === "error" ||
    appToolField(output, "isError") === true ||
    appToolField(result, "isError") === true ||
    status === "failed"
  ) {
    const error = appToolField(result, "error");
    const message = appToolText(
      appToolField(error, "message") ??
        error ??
        appToolField(result, "message") ??
        appToolField(result, "text"),
    );
    return message && !/^[{[]/.test(message) ? message : "App action failed";
  }
  const structured = appToolField(result, "structured") ?? result;
  const contentBlock = appToolField(appToolField(structured, "0"), "type");
  const collection =
    appToolArray(structured) && contentBlock === undefined
      ? structured
      : ["results", "issues", "items", "tools", "apps", "matches", "messages", "events", "records"]
          .map((key) => appToolField(structured, key))
          .find(appToolArray);
  if (collection) {
    const count = appToolField(collection, "length");
    if (typeof count !== "number" || !Number.isSafeInteger(count) || count < 0) return null;
    return count === 0 ? "Nothing found" : `${count} ${count === 1 ? "result" : "results"}`;
  }
  return resultStatus === "ok" || resultStatus === "opened" || resultStatus === "connected"
    ? "Done"
    : null;
}

export function describeAppTool(
  toolName: string | null | undefined,
  input: unknown,
  output?: unknown,
  status?: string,
): { readonly title: string; readonly outcome: string | null } | null {
  const name = toolName?.toLowerCase().match(appToolNames)?.[1];
  if (!name) return null;
  const app = appToolText(appToolField(input, "app"));
  const displayName = appToolText(appToolField(input, "appName"));
  const appName =
    displayName ||
    (app === "crm"
      ? "CRM"
      : readableApprovalId(app).replace(/\b\w/g, (letter) => letter.toUpperCase())) ||
    "App";
  let title: string;
  if (name === "apps") title = "Listed apps";
  else if (name === "app_open") title = `Opened ${appName}`;
  else if (name === "app_tools") title = `${appName} · Looked up tools`;
  else if (name === "tool_search") {
    const query = appToolText(appToolField(input, "query"));
    title = query ? `Searched app tools for “${query}”` : "Searched app tools";
  } else {
    const tool = appToolText(appToolField(input, "tool"));
    const words = approvalWords(tool);
    const past = appToolReadVerbs.get(words[0] ?? "");
    const headline = past
      ? [past, ...words.slice(1)].join(" ")
      : approvalHeadline(tool, appName, approvalFields(appToolField(input, "arguments")));
    const action = headline.startsWith("Run ")
      ? readableApprovalId(tool) || "App action"
      : headline;
    title = `${appName} · ${action.charAt(0).toUpperCase()}${action.slice(1)}`;
  }
  return { title, outcome: appToolOutcome(output, status) };
}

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
