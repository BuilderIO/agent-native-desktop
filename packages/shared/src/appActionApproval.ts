import type { PendingAppActionApproval } from "@t3tools/contracts";
import { resolveT3McpToolPresentation } from "./t3McpToolPresentation.ts";

const approvalWords = (text: string) =>
  text
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);

const readableApprovalId = (id: string) => approvalWords(id).join(" ");
const shortText = (text: string, limit = 200) => {
  const collapsed = text.replace(/\s+/g, " ").trim();
  return collapsed.length > limit ? `${collapsed.slice(0, limit)}…` : collapsed;
};
const argumentEntries = (value: unknown): [string, unknown][] => {
  try {
    return typeof value === "object" && value !== null ? Object.entries(value) : [];
  } catch {
    return [];
  }
};
const normalizedField = (name: string) => name.toLowerCase().replace(/[-_]/g, "");

function approvalFields(args: unknown) {
  const fields = new Map<string, unknown>();
  const seen = new Set<unknown>();
  const queue = [{ value: args, depth: 0 }];
  for (let index = 0; index < queue.length && index < 200; index++) {
    const current = queue[index]!;
    if (seen.has(current.value) || current.depth > 8) continue;
    seen.add(current.value);
    for (const [key, value] of argumentEntries(current.value)) {
      const name = normalizedField(key);
      if (!fields.has(name)) fields.set(name, value);
      if (typeof value === "object" && value !== null && queue.length < 200)
        queue.push({ value, depth: current.depth + 1 });
    }
  }
  return fields;
}

const firstField = (fields: Map<string, unknown>, names: string[]) =>
  names.map((name) => fields.get(name)).find((value) => value !== undefined && value !== null);

function approvalPerson(value: unknown) {
  if (typeof value === "string") return shortText(value, 120);
  const fields = new Map(
    argumentEntries(value).map(([key, child]) => [normalizedField(key), child]),
  );
  const name = firstField(fields, ["name", "displayname"]);
  const email = firstField(fields, ["email", "address"]);
  const readableName = typeof name === "string" ? shortText(name, 120) : "";
  const readableEmail = typeof email === "string" ? shortText(email, 120) : "";
  return readableName && readableEmail
    ? `${readableName} <${readableEmail}>`
    : readableName || readableEmail;
}

function approvalPeople(value: unknown) {
  try {
    const values =
      typeof value === "string" ? value.split(/[,;]/) : Array.isArray(value) ? value : [value];
    const people = values.map(approvalPerson).filter(Boolean);
    const first = people[0]?.replace(/ <[^<>]+>$/, "");
    return {
      detail: [
        ...people.slice(0, 3),
        ...(people.length > 3 ? [`+${people.length - 3} more`] : []),
      ].join(", "),
      headline: first
        ? `${first}${people.length > 1 ? ` and ${people.length - 1} ${people.length === 2 ? "other" : "others"}` : ""}`
        : "",
    };
  } catch {
    return { detail: "", headline: "" };
  }
}

function approvalDate(value: unknown, depth = 0): string {
  if (depth > 8) return "";
  if (typeof value === "object" && value !== null) {
    const fields = new Map(argumentEntries(value));
    return approvalDate(fields.get("dateTime") ?? fields.get("date"), depth + 1);
  }
  if (typeof value !== "string" && typeof value !== "number") return "";
  if (typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value)) {
    const timestamp = Date.parse(`${value}T00:00:00`);
    return Number.isNaN(timestamp) ? shortText(value) : new Intl.DateTimeFormat().format(timestamp);
  }
  const timestamp = typeof value === "number" ? value : Date.parse(value);
  if (!Number.isFinite(timestamp) || Math.abs(timestamp) > 8.64e15) return shortText(String(value));
  return new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" }).format(
    timestamp,
  );
}

function approvalHeadline(tool: string, appName: string, fields: Map<string, unknown>) {
  const toolWords = approvalWords(tool);
  const verbs = ["type", "action", "operation", "op", "command", "method"].flatMap((key) => {
    const value = fields.get(key);
    return typeof value === "string" &&
      !(
        key === "method" &&
        /^(GET|HEAD|POST|PUT|PATCH|DELETE|OPTIONS|CONNECT|TRACE)$/i.test(value.trim())
      )
      ? approvalWords(value)
      : [];
  });
  const toolHasAction = toolWords.some((word) =>
    [
      "send",
      "reply",
      "forward",
      "delete",
      "trash",
      "destroy",
      "purge",
      "remove",
      "invite",
      "share",
      "unshare",
      "revoke",
      "post",
      "comment",
      "publish",
      "cancel",
      "email",
    ].includes(word),
  );
  const action =
    verbs.length > 0 &&
    (!toolHasAction || toolWords.includes("manage") || toolWords.includes("draft"))
      ? verbs
      : toolWords;
  const has = (...words: string[]) => words.some((word) => action.includes(word));
  const batch = firstField(fields, ["updates", "eventids"]);
  if (toolWords.includes("event") && Array.isArray(batch) && batch.length > 1)
    return `${has("delete") ? "Delete" : has("restore") ? "Restore" : "Update"} ${batch.length} events`;
  const noun =
    [
      "snippet",
      "comment",
      "issue",
      "task",
      "note",
      "document",
      "event",
      "calendar",
      "resource",
      "draft",
      "email",
      "message",
      "post",
    ].find((word) => toolWords.includes(word)) ?? (toolWords.includes("gmail") ? "email" : "item");
  const item = `this ${noun}`;
  const fallback = `Run ${readableApprovalId(tool) || "action"} in ${appName}`;
  if (["list", "get", "search", "view", "read", "find", "count"].includes(toolWords[0] ?? ""))
    return fallback;
  if (has("draft") && !has("send")) return fallback;
  if (has("cancel")) return `Cancel ${item}`;
  if (has("trash")) return `Move ${item} to the trash`;
  if (has("delete", "destroy", "purge")) return `Delete ${item}`;
  if (has("remove")) return `Remove ${item}`;
  if (has("unshare", "revoke")) return `Stop sharing ${item}`;
  const recipients = approvalPeople(firstField(fields, ["to", "recipients", "emails", "email"]));
  const destination = recipients.headline ? ` to ${recipients.headline}` : "";
  if (has("reply")) return `Reply to ${item}${destination}`;
  if (has("forward")) return `Forward ${item}${destination}`;
  if (has("send") || action[0] === "email") {
    if (fields.has("method") && firstField(fields, ["path", "url", "endpoint"]) !== undefined)
      return fallback;
    return `${noun === "email" || toolWords.includes("draft") ? "Send an email" : `Send ${item}`}${destination}`;
  }
  const guests = approvalPeople(
    firstField(fields, [
      "attendees",
      "addattendees",
      "guests",
      "invitees",
      "participants",
      "emails",
      "email",
    ]),
  );
  if (has("invite") || (noun === "event" && guests.headline)) {
    const place = toolWords.includes("organization")
      ? "this organization"
      : noun === "event"
        ? "this event"
        : item;
    return `Invite ${guests.headline || "people"} to ${place}`;
  }
  if (has("share"))
    return `Share ${item}${recipients.headline ? ` with ${recipients.headline}` : ""}`;
  if (has("publish")) return `Publish ${item}`;
  if (has("post", "comment"))
    return noun === "comment" || has("comment") ? "Post a comment" : `Post ${item}`;
  const sendUpdates = fields.get("sendupdates");
  if (
    noun === "event" &&
    (sendUpdates === true || sendUpdates === "all" || sendUpdates === "externalOnly")
  )
    return `${has("create") ? "Create" : has("update") ? "Update" : "Change"} this event and notify ${sendUpdates === "externalOnly" ? "its external guests" : "its guests"}`;
  return fallback;
}

// send-drafts carries one destination and message per reply. Flattening the arguments
// would silently pair the first fields and leave the rest of the batch out of the review.
function teamChatBatch(request: Pick<PendingAppActionApproval, "app" | "tool" | "arguments">) {
  if (request.tool !== "send-drafts" || !/(?:^|:)(?:team-chat|slack-2|slack)$/.test(request.app))
    return null;
  const args = new Map(argumentEntries(request.arguments));
  const operation = args.get("operation");
  if (operation !== "send" && operation !== "undo") return null;
  const items = args.get(operation === "send" ? "drafts" : "draftIds");
  if (!Array.isArray(items) || !items.length) return null;
  const count = items.length;
  const verb = operation === "send" ? "Send" : "Undo sending";
  return {
    headline: `${verb} ${count} ${count === 1 ? "reply" : "replies"}`,
    count,
    undo: operation === "undo",
    drafts: operation === "send" ? items : [],
  };
}

function teamChatDetails(
  drafts: readonly unknown[],
  labels = { to: "To", answering: "Answering", message: "Message" },
) {
  const details: { label: string; value: string }[] = [];
  for (const [index, draft] of drafts.entries()) {
    const fields = new Map(argumentEntries(draft));
    const to = fields.get("to");
    const text = fields.get("text");
    if (typeof to !== "string" || !to.trim() || typeof text !== "string" || !text.trim())
      return null;
    const prefix = drafts.length > 1 ? `${index + 1}. ` : "";
    details.push({ label: prefix + labels.to, value: visibleAddresses(to) });
    const answering = fields.get("answering");
    if (typeof answering === "string" && answering)
      details.push({ label: prefix + labels.answering, value: visibleText(answering) });
    details.push({ label: prefix + labels.message, value: visibleText(text) });
  }
  return details;
}

export function appActionApprovalHeadline(
  request: Pick<PendingAppActionApproval, "app" | "tool" | "arguments">,
) {
  const batch = teamChatBatch(request);
  if (batch) return batch.headline;
  const appName =
    readableApprovalId(request.app).replace(/\b\w/g, (letter) => letter.toUpperCase()) || "App";
  // Only call-level fields and the operation envelope may contribute to a broadcast headline.
  const fields = new Map(
    argumentEntries(request.arguments).map(([key, value]) => [normalizedField(key), value]),
  );
  for (const [key, value] of argumentEntries(fields.get("operation"))) {
    const name = normalizedField(key);
    if (!fields.has(name)) fields.set(name, value);
  }
  return shortText(approvalHeadline(request.tool, appName, fields), 199);
}

export function describeAppActionApproval(
  request: Pick<PendingAppActionApproval, "app" | "tool" | "arguments" | "kind" | "accountEmail">,
  replyCopy?: (
    count: number,
    undo: boolean,
  ) => { headline: string; to: string; answering: string; message: string },
) {
  const appName =
    readableApprovalId(request.app).replace(/\b\w/g, (letter) => letter.toUpperCase()) || "App";
  const batch = teamChatBatch(request);
  if (batch) {
    const copy = replyCopy?.(batch.count, batch.undo);
    return {
      appName,
      headline: copy?.headline ?? batch.headline,
      details: teamChatDetails(batch.drafts, copy) ?? [],
    };
  }
  const fields = approvalFields(request.arguments);
  const details: { label: string; value: string }[] = [];
  const add = (label: string, value: string) => {
    if (value) details.push({ label, value: visibleText(value) });
  };
  const field = (...names: string[]) => firstField(fields, names);
  const text = (value: unknown) => (typeof value === "string" ? shortText(value) : "");
  if (
    request.kind === "desktop_action" &&
    request.app === "calendar" &&
    request.tool === "list-events" &&
    request.accountEmail
  ) {
    const range = new Map(argumentEntries(request.arguments));
    add("Account", request.accountEmail);
    add("From", text(range.get("from")));
    add("Until", text(range.get("to")));
    add("Format", text(range.get("format")));
    return { appName, headline: "List Calendar events", details };
  }
  add("To", approvalPeople(field("to", "recipients")).detail);
  add("Cc", approvalPeople(field("cc")).detail);
  add("Bcc", approvalPeople(field("bcc")).detail);
  add(
    "Guests",
    approvalPeople(
      field("attendees", "addattendees", "guests", "invitees", "participants", "emails"),
    ).detail,
  );
  add("Channel", text(field("channelname", "channel", "channelid")));
  add("Subject", text(field("subject")));
  add("Title", text(field("title", "summary")));
  // An app may nest its fields under `message`, so only a string can be the message itself.
  const messageText = ["message", "bodytext", "body", "text", "content", "description"]
    .map((name) => fields.get(name))
    .find((value) => typeof value === "string");
  // Whole: this may be the only place a person reads what will be sent.
  add("Message", typeof messageText === "string" ? messageText.trim() : "");
  add(
    "When",
    [
      approvalDate(field("start", "startat", "starttime", "startdate", "datetime", "date")),
      approvalDate(field("end", "endat", "endtime", "enddate")),
    ]
      .filter(Boolean)
      .join(" – "),
  );
  const updates = field("sendupdates");
  if (updates !== undefined)
    add(
      "Notify guests",
      updates === false || updates === "none"
        ? "No"
        : updates === true || updates === "all"
          ? "Yes"
          : updates === "externalOnly"
            ? "Yes (external guests only)"
            : text(updates),
    );
  const id = field(
    "issueid",
    "noteid",
    "eventid",
    "messageid",
    "threadid",
    "documentid",
    "resourceid",
    "draftid",
    "id",
  );
  if (typeof id === "string" || typeof id === "number") {
    const value = String(id);
    add("Item (id)", value.length > 24 ? `${value.slice(0, 8)}…${value.slice(-6)}` : value);
  }
  return {
    appName,
    headline: visibleText(appActionApprovalHeadline(request)),
    details,
  };
}

const showCodePoint = (character: string) =>
  `[U+${character.codePointAt(0)!.toString(16).toUpperCase().padStart(4, "0")}]`;

/**
 * Text from an app as a person can trust it: characters that reorder, hide or break a line are
 * written out, so what is shown is what is there. Joiners stay, since emoji and several scripts
 * need them.
 */
export const visibleText = (text: string) =>
  text
    .replace(/\r\n/g, "\n")
    .replace(
      /(?![\t\n\u200C\u200D])[\p{Cc}\p{Cf}\u2028\u2029\u115F\u1160\u3164\uFFA0]/gu,
      showCodePoint,
    );

const visibleAddresses = (text: string) =>
  visibleText(text).replace(/[\t\u200C\u200D]/g, showCodePoint);

/** A Mail call that sends email now or later. Connected workspaces prefix the app's id. */
export const isMailSend = (request: Pick<PendingAppActionApproval, "app" | "tool">) =>
  /(?:^|:)mail(?:-2)?$/.test(request.app) && /^(?:send|schedule)(?:-|$)/.test(request.tool);

/** A Calendar call that changes saved events, which it names only by id. */
const changesSavedEvents = (
  request: Pick<PendingAppActionApproval, "app" | "tool" | "arguments">,
) =>
  /(?:^|:)calendar(?:-2)?$/.test(request.app) &&
  request.tool === "manage-event" &&
  new Map(argumentEntries(request.arguments)).get("operation") !== "create";

/** Whether the call's arguments cannot tell a person what it does, so only the app's notice can. */
export const needsReviewNotice = (
  request: Pick<PendingAppActionApproval, "app" | "tool" | "arguments">,
) => {
  if (isMailSend(request) || changesSavedEvents(request)) return true;
  const batch = teamChatBatch(request);
  return batch !== null && teamChatDetails(batch.drafts) === null;
};

/** Calendar may read a time given without an offset in another zone than the one its notice shows. */
export function hasUnzonedEventTime(
  request: Pick<PendingAppActionApproval, "app" | "tool" | "arguments">,
): boolean {
  if (!changesSavedEvents(request)) return false;
  const updates = new Map(argumentEntries(request.arguments)).get("updates");
  return [request.arguments, ...(Array.isArray(updates) ? updates : [])].some((change) =>
    argumentEntries(change).some(
      ([key, value]) =>
        (key === "startAt" || key === "endAt") &&
        typeof value === "string" &&
        /\d[T ]\d/.test(value) &&
        !/(?:z|[+-]\d{2}:?\d{2})$/i.test(value.trim()),
    ),
  );
}

function callVerbs(request: Pick<PendingAppActionApproval, "tool" | "arguments">) {
  const operation = new Map(argumentEntries(request.arguments)).get("operation");
  const words = [
    ...approvalWords(request.tool),
    ...(typeof operation === "string" ? approvalWords(operation) : []),
  ];
  const has = (...any: string[]) => any.some((word) => words.includes(word));
  const delivers = has("send", "notify");
  const passesOn =
    has("post", "publish", "share", "forward", "reply", "respond") || has("schedule", "invite");
  const onlySavesOrRemoves =
    !delivers &&
    (has("delete", "remove", "trash", "cancel") || (has("draft", "drafts") && !passesOn));
  const reachesPeople =
    delivers ||
    passesOn ||
    words[0] === "message" ||
    has("comment", "email", "rsvp") ||
    (has("edit", "update") && has("message"));
  return { onlySavesOrRemoves, reachesPeople };
}

const READ_BEFORE_APPROVING =
  /^(?:text|message|message_?text|body|body_?text|body_?html|html|content|comment|notes?|caption|subject|title|name|display_?name|real_?name|description|to|cc|bcc|recipients?|attendees?|guests?|invitees?|participants?|\w*emails?)$/i;

/**
 * Whether words a person must read before approving are missing from the app's stored call. Apps
 * scrub what looks like a secret from it but use the original. Ids are scrubbed too, and don't count.
 * Hidden words count for any call not known to only save or remove; a stored call that can't be read
 * counts only for one known to reach people, since an app may not send it.
 */
export function hidesCallText(
  request: Pick<PendingAppActionApproval, "tool" | "arguments">,
  recipients: ReadonlyArray<string>,
  stored: unknown,
): boolean {
  const { onlySavesOrRemoves, reachesPeople } = callVerbs(request);
  if (onlySavesOrRemoves) return false;
  if (typeof stored !== "object" || stored === null) return reachesPeople || recipients.length > 0;
  const hidden = (value: unknown, read: boolean): boolean => {
    if (typeof value === "string") return read && value.includes("[redacted]");
    if (Array.isArray(value)) return value.some((item) => hidden(item, read));
    return argumentEntries(value).some(
      ([key, child]) =>
        !/(?:^id|Id|_id|Ids|_ids)$/.test(key) &&
        hidden(child, read || READ_BEFORE_APPROVING.test(key)),
    );
  };
  return hidden(stored, false);
}

/** What Calendar's notice leaves out: the number it gives, or a null count when its text is cut. */
export function unlistedEvents(notice: string): { readonly count: number | null } | null {
  const text = notice.trim();
  const count = /(?:^|\n)and (\d+) more\b[^\n]*$/.exec(text)?.[1];
  if (count !== undefined) return { count: Number(count) };
  return text.endsWith("…") ? { count: null } : null;
}

/** Null for a call that sends at once; `at` is empty when a scheduled call names no readable time. */
export function mailSendSchedule(
  request: Pick<PendingAppActionApproval, "tool" | "arguments">,
): { readonly at: string } | null {
  if (!request.tool.startsWith("schedule")) return null;
  const sendAt = new Map(argumentEntries(request.arguments)).get("sendAt");
  return { at: typeof sendAt === "string" ? visibleText(approvalDate(sendAt)) : "" };
}

const MAIL_NOTICE_HEADERS = ["From", "To", "Cc", "Bcc", "Subject", "Attachments"] as const;
export type MailNoticeHeader = (typeof MAIL_NOTICE_HEADERS)[number];

export interface MailNotice {
  /** In the order Mail lists them; Mail leaves out an empty Cc, Bcc or Attachments. */
  readonly headers: ReadonlyArray<{ readonly name: MailNoticeHeader; readonly value: string }>;
  readonly body: string;
  /** Parts every email has that this notice does not give. */
  readonly missing: ReadonlyArray<"From" | "To" | "Subject" | "Message">;
}

/**
 * Reads the email in Mail's review notice: one header per line in a fixed order, a blank line, then
 * the body. Everything after the first blank line is body, so a body cannot add a header. Null means
 * the header block is not in that form and must not be presented as fields.
 */
export function readMailNotice(notice: string): MailNotice | null {
  const split = notice.indexOf("\n\n");
  const lines = (split === -1 ? notice : notice.slice(0, split)).split("\n");
  const headers: { name: MailNoticeHeader; value: string }[] = [];
  let last = -1;
  for (const line of lines) {
    const order = MAIL_NOTICE_HEADERS.findIndex((name) => line.startsWith(`${name}:`));
    if (order <= last) return null;
    last = order;
    const name = MAIL_NOTICE_HEADERS[order]!;
    const value = line.slice(name.length + 1).trim();
    if (value)
      headers.push({
        name,
        value:
          name === "Subject" || name === "Attachments"
            ? visibleText(value)
            : visibleAddresses(value),
      });
  }
  const body = split === -1 ? "" : visibleText(notice.slice(split + 2)).trim();
  const has = (...names: MailNoticeHeader[]) => headers.some(({ name }) => names.includes(name));
  return {
    headers,
    body,
    missing: [
      ...(has("From") ? [] : (["From"] as const)),
      ...(has("To", "Cc", "Bcc") ? [] : (["To"] as const)),
      ...(has("Subject") ? [] : (["Subject"] as const)),
      ...(body ? [] : (["Message"] as const)),
    ],
  };
}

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
    return "App action failed";
  }
  if (resultStatus === "ok" && appToolField(appToolField(result, "pane"), "status") === "error")
    return "Saved; pane unavailable";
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
  if (
    resultStatus === "ok" ||
    resultStatus === "opened" ||
    resultStatus === "connected" ||
    status === "completed"
  )
    return "Done";
  if (status === "pending" || status === "running" || status === "inProgress") return "Working…";
  if (status === "waiting") return "Waiting";
  if (status === "declined") return "Declined";
  if (status === "cancelled" || status === "interrupted" || status === "stopped") return "Stopped";
  return null;
}

// A provider can finish a Docs call without saving an edit. Only use the
// bridge's structured result, never page content or text from the model.
function docsActivity(tool: string, args: unknown, result: unknown, completed: boolean) {
  const data = appToolField(result, "structured");
  const status = appToolField(result, "status");
  if (
    status === "error" &&
    appToolField(data, "tool") === tool &&
    appToolField(data, "inputSchema") !== undefined
  )
    return "Checked requirements. No changes made.";
  if (!completed) return null;
  if (tool === "get-content-page" || tool === "view-screen") return "Read only";
  if (
    tool === "configure-content-database-property" &&
    appToolField(args, "operation") === "change-type" &&
    appToolField(args, "dryRun") === true
  )
    return "Preview only. No changes made.";
  if (tool === "append-content-checklist") {
    const appended = appToolField(data, "appended");
    if (
      status !== "ok" ||
      appToolField(data, "verified") !== true ||
      typeof appended !== "number" ||
      !Number.isSafeInteger(appended) ||
      appended < 1
    )
      return "Change unconfirmed";
    return appToolField(appToolField(result, "pane"), "status") === "error"
      ? null
      : "Checklist saved";
  }
  if (
    tool === "create-content-page" ||
    tool === "update-content-page" ||
    tool === "create-content-database-row"
  ) {
    const saved = appToolField(data, tool === "create-content-database-row" ? "row" : "page");
    const id = appToolField(saved, "id");
    const expectedId = tool === "update-content-page" ? appToolField(args, "pageId") : undefined;
    if (status !== "ok" || !appToolText(id) || (expectedId !== undefined && expectedId !== id))
      return "Change unconfirmed";
  }
  return null;
}

export function describeAppTool(
  toolName: string | null | undefined,
  input: unknown,
  output?: unknown,
  status?: string,
): { readonly appName: string; readonly title: string; readonly outcome: string | null } | null {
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
  let outcome = appToolOutcome(output, status);
  if (name === "apps") title = "Listed apps";
  else if (name === "app_open") {
    const path = appToolText(appToolField(input, "path"));
    const action = /(?:^|\/)search(?:\/|\?)/.test(path)
      ? "Opened search"
      : path
        ? "Opened page"
        : "Showed inbox";
    title = `${appName} · ${app.toLowerCase() === "mail" || path ? action : "Showed app"}`;
  } else if (name === "app_tools") title = `${appName} · Looked up tools`;
  else if (name === "tool_search") {
    const query = appToolText(appToolField(input, "query"));
    title = query ? `Searched app tools for “${query}”` : "Searched app tools";
  } else {
    const tool = appToolText(appToolField(input, "tool"));
    const words = approvalWords(tool);
    const result = appToolField(output, "structuredContent") ?? output;
    const resultStatus = appToolField(result, "status");
    const completed =
      (status === undefined || status === "completed") &&
      resultStatus !== "needs_approval" &&
      resultStatus !== "held" &&
      outcome !== "App action failed";
    const past = completed && appToolReadVerbs.get(words[0] ?? "");
    const args = appToolField(input, "arguments");
    const headline = past
      ? [past, ...words.slice(1)].join(" ")
      : (teamChatBatch({ app, tool, arguments: args })?.headline ??
        approvalHeadline(tool, appName, approvalFields(args)));
    const verb = appToolField(args, "operation");
    const writePast = new Map([
      ["create", "Created"],
      ["update", "Updated"],
      ["delete", "Deleted"],
      ["trash", "Trashed"],
    ]);
    const pastWrite = writePast.get(typeof verb === "string" ? verb : (words[0] ?? ""));
    const noun = words
      .filter((word) => !["manage", "create", "update", "delete", "trash"].includes(word))
      .join(" ");
    const docsOutcome =
      app === "content" &&
      (status === "completed" ||
        status === "failed" ||
        (status === undefined && resultStatus != null))
        ? docsActivity(tool, args, result, completed)
        : null;
    outcome = docsOutcome ?? outcome;
    const wrote =
      completed &&
      docsOutcome === null &&
      (resultStatus === "ok" || (resultStatus == null && output != null && status === "completed"));
    const action =
      pastWrite && wrote
        ? `${pastWrite} ${noun || "item"}`
        : headline.startsWith("Run ")
          ? readableApprovalId(tool) || "App action"
          : headline;
    title = `${appName} · ${action.charAt(0).toUpperCase()}${action.slice(1)}`;
  }
  return { appName, title, outcome };
}

const agentNativeToolPattern = /(?:^|[._/]|__)(agent_native_[a-z0-9_]+)$/;

const pluralize = (count: number, singular: string, plural = `${singular}s`) =>
  `${count} ${count === 1 ? singular : plural}`;

function summarizeCanvasShapeCounts(elements: ReadonlyArray<unknown>): string {
  const counts = new Map<string, number>();
  let frames = 0;
  for (const item of elements) {
    if (typeof item !== "object" || item === null) continue;
    const record = item as Record<string, unknown>;
    const type = typeof record.type === "string" ? record.type.toLowerCase() : "";
    if (type === "frame") {
      frames++;
      continue;
    }
    const kind =
      type === "ellipse" && record.width !== undefined && record.width === record.height
        ? "circle"
        : type === "rectangle" ||
            type === "ellipse" ||
            type === "text" ||
            type === "arrow" ||
            type === "diamond" ||
            type === "triangle"
          ? type
          : "object";
    counts.set(kind, (counts.get(kind) ?? 0) + 1);
  }
  const shapeParts = Array.from(counts, ([kind, count]) =>
    kind === "text" ? pluralize(count, "text item") : pluralize(count, kind),
  );
  if (frames > 0) {
    const withShapes = shapeParts.length ? ` with ${shapeParts.join(", ")}` : "";
    return `Create ${pluralize(frames, "frame")}${withShapes} in the open app.`;
  }
  const total = Array.from(counts.values()).reduce((sum, n) => sum + n, 0);
  const breakdown = shapeParts.length ? ` (${shapeParts.join(", ")})` : "";
  return `Add ${pluralize(total || elements.length, "editable object")}${breakdown} to the canvas.`;
}

export function summarizeAgentNativeToolCall(toolName: string, input: unknown): string | null {
  const canonical = toolName.toLowerCase().match(agentNativeToolPattern)?.[1];
  if (!canonical) return null;
  const record =
    typeof input === "object" && input !== null && !Array.isArray(input)
      ? (input as Record<string, unknown>)
      : {};
  switch (canonical) {
    case "agent_native_create_content": {
      const elements = Array.isArray(record.elements) ? record.elements : [];
      return elements.length > 0
        ? summarizeCanvasShapeCounts(elements)
        : "Create editable content in the open app.";
    }
    case "agent_native_edit_selection": {
      const changes: string[] = [];
      if (typeof record.name === "string" && record.name.trim()) changes.push("rename");
      if (typeof record.fill === "string" && record.fill.trim())
        changes.push(`fill ${shortText(record.fill, 30)}`);
      if (typeof record.opacity === "number" && Number.isFinite(record.opacity))
        changes.push(`opacity ${Math.round(record.opacity * 100)}%`);
      return changes.length > 0
        ? `Edit the selected object (${changes.join(", ")}).`
        : "Edit the selected object in the open app.";
    }
    case "agent_native_update_elements": {
      const updates = Array.isArray(record.updates) ? record.updates : [];
      return updates.length > 0
        ? `Update ${pluralize(updates.length, "element")} in the open app.`
        : "Update elements in the open app.";
    }
    case "agent_native_set_canvas_background": {
      const color = typeof record.color === "string" ? shortText(record.color, 30) : "";
      return color
        ? `Change the canvas background to ${color}.`
        : "Change the canvas background in the open app.";
    }
    case "agent_native_app_call": {
      const described = describeAppTool("agent_native_app_call", record, undefined, "running");
      return described?.title ?? null;
    }
    case "agent_native_app_open": {
      const described = describeAppTool("agent_native_app_open", record, undefined, "running");
      if (described && (typeof record.type === "string" || typeof record.click === "string"))
        return `${appOpenQuestion(described.appName, record)}.`;
      return described?.title ?? "Open an app.";
    }
    case "agent_native_app_pin_to_dock":
    case "agent_native_app_get": {
      const app =
        typeof record.query === "string" && record.query.trim()
          ? shortText(record.query, 60)
          : typeof record.app === "string" && record.app.trim()
            ? shortText(record.app, 60)
            : "";
      if (canonical === "agent_native_app_pin_to_dock")
        return `Pin ${app || "an app"} to the Dock.`;
      const action = record.action === "open" ? "Open" : "Install";
      return app ? `${action} ${app}.` : `${action} an app.`;
    }
    case "agent_native_app_import_github": {
      const repo =
        typeof record.repo === "string" && record.repo.trim()
          ? shortText(record.repo, 80)
          : typeof record.url === "string" && record.url.trim()
            ? shortText(record.url, 80)
            : "";
      return repo ? `Import ${repo} from GitHub.` : "Import an app from GitHub.";
    }
    case "agent_native_app_verify_import":
      return "Verify the imported local app preview.";
    case "agent_native_app_open_recent":
      return "Open a recent item.";
    case "agent_native_manage_app": {
      if (record.target === "personal") {
        const app = typeof record.app === "string" ? shortText(record.app, 80) : "the app";
        if (record.action === "install") return `Sync ${app} privately across Macs.`;
        if (record.action === "restore") return `Restore ${app} from your account.`;
        if (record.action === "uninstall")
          return `Delete only the private copy of ${app} from your account.`;
        return `Check private sync for ${app}.`;
      }
      if (record.target === "installed") {
        const verb =
          record.action === "status"
            ? "Check version history for"
            : record.action === "uninstall"
              ? "Uninstall"
              : record.action === "restore"
                ? "Restore"
                : "Update";
        return (
          verb +
          " " +
          (typeof record.app === "string" ? shortText(record.app, 80) : "the installed app") +
          (typeof record.modId === "string" ? " (" + shortText(record.modId, 80) + ")" : "") +
          "."
        );
      }
      const targets: Record<string, string> = {
        mac_app: "the Mac app",
        t3: "T3",
        t3_build: "the T3 build",
        t3_mods: "T3 mods",
        t3_upstream: "T3 from upstream",
        desktop: "Desktop",
      };
      const verbs: Record<string, string> = {
        open: "Open",
        status: "Check the status of",
        install: "Install",
        update: "Update",
        check: "Check for updates to",
      };
      const target = targets[String(record.target)] ?? "the app";
      const verb = verbs[String(record.action)] ?? "Manage";
      return `${verb} ${target}.`;
    }
    case "agent_native_apply_source":
      return "Build and apply your source edits to the open app.";
    case "agent_native_prepare_source":
      return "Prepare the open app's source files for editing.";
    case "agent_native_dbeaver_script":
      return "Write a SQL script in DBeaver.";
    case "agent_native_tabs": {
      const action = typeof record.action === "string" ? readableApprovalId(record.action) : "";
      return action ? `Manage app tabs (${action}).` : "Manage open app tabs.";
    }
    default:
      return null;
  }
}

const about = (sentence: (app: string) => string, unnamed: string) => (app: string | undefined) =>
  app === undefined ? unnamed : sentence(app);

/** This tool can also click, and replace the text in a field or draft. That must never read as Open. */
function appOpenQuestion(app: string | undefined, input: unknown) {
  if (typeof input !== "object" || input === null)
    return app === undefined ? "Open an app, or type in it" : `Open ${app}, or type in it`;
  const { click, type } = input as Record<string, unknown>;
  const target = app ?? "an app";
  if (typeof type === "string")
    return typeof click === "string"
      ? `Click in ${target} and replace the text there`
      : `Replace the text in the open field in ${target}`;
  return typeof click === "string" ? `Click in ${target}` : `Open ${target}`;
}

const APP_TOOL_QUESTIONS = new Map<string, (app: string | undefined, input?: unknown) => string>([
  ["agent_native_app_call", () => "Use a connected app"],
  ["agent_native_app_get", about((app) => `Get or open ${app}`, "Get or open an app")],
  ["agent_native_app_open", appOpenQuestion],
  [
    "agent_native_app_pin_to_dock",
    about((app) => `Pin ${app} to the Dock`, "Pin an app to the Dock"),
  ],
  ["agent_native_app_tools", about((app) => `See what ${app} can do`, "See what an app can do")],
  ["agent_native_apps", () => "List your apps"],
  ["agent_native_tool_search", () => "Search what your apps can do"],
  ["agent_native_screenshot", () => "Take a picture of the open app"],
  ["agent_native_read_elements", () => "Read the open drawing"],
  ["agent_native_selected_chart", () => "Read the selected chart"],
  ["app_get_state", about((app) => `Check ${app}`, "Check an app")],
  ["app_list_mods", about((app) => `List the mods for ${app}`, "List an app's mods")],
  ["app_install_mod", about((app) => `Install a mod in ${app}`, "Install a mod")],
  ["app_remove_mod", about((app) => `Remove a mod from ${app}`, "Remove a mod")],
  ["app_set_setting", about((app) => `Change a setting in ${app}`, "Change an app setting")],
  [
    "app_rebuild_and_reload",
    about((app) => `Rebuild and reload ${app}`, "Rebuild and reload an app"),
  ],
  [
    "app_switch_to_dev_mode",
    about((app) => `Prepare ${app} for changes`, "Prepare an app for changes"),
  ],
  [
    "app_open_publish_mod",
    about((app) => `Review or publish a mod for ${app}`, "Review or publish a mod"),
  ],
  ["app_open_publish_app", () => "Review or publish this app"],
  [
    "custom_app_prepare",
    about((app) => `Prepare ${app} for changes`, "Prepare an app for changes"),
  ],
  [
    "custom_app_fork",
    about((app) => `Make your own version of ${app}`, "Make your own version of an app"),
  ],
  [
    "custom_app_status",
    about((app) => `Check your version of ${app}`, "Check your own app versions"),
  ],
  ["custom_app_stop", about((app) => `Stop editing ${app}`, "Stop editing an app")],
  [
    "custom_app_publish",
    about(
      (app) => `Save your version of ${app} on this computer`,
      "Save your version of an app on this computer",
    ),
  ],
  ["custom_app_list_mods", about((app) => `List the mods for ${app}`, "List an app's mods")],
  [
    "custom_app_install_mod",
    about((app) => `Prepare a mod for ${app}`, "Prepare a mod for an app"),
  ],
  [
    "custom_app_select",
    about((app) => `Switch the version of ${app}`, "Switch the version of an app"),
  ],
  [
    "custom_app_resync",
    about((app) => `Update your version of ${app}`, "Update your version of an app"),
  ],
  [
    "custom_app_revert",
    about(
      (app) => `Delete your version of ${app} and its unsaved changes`,
      "Delete your version of an app and its unsaved changes",
    ),
  ],
  ["store_find_apps", () => "Find apps and mods"],
  ["store_search_github", () => "Search GitHub for apps"],
  ["preview_capture", () => "Capture a web page"],
  ["preview_sign_in", () => "Fill in a saved sign-in"],
  ["browser_recall", () => "Search pages you visited"],
  ["mailspring_read", () => "Read mail in Mailspring"],
  ["t3_slack_watch_read", () => "Read your watched Slack channels"],
  ["t3_assistant_memory", () => "Read or change what Assistant remembers"],
]);

/** What a question about one of our app tools says. `app` is its display name, if known. */
export function appToolQuestion(
  tool: string,
  app: string | undefined,
  input?: unknown,
): string | undefined {
  return APP_TOOL_QUESTIONS.get(tool)?.(app, input);
}

const MAX_DETAIL_TEXT = 500;
const MAX_DETAILS = 4_000;

/** The call's arguments, for Show details only. Long text is shortened and says so. */
export function questionDetails(input: unknown): string {
  const details =
    JSON.stringify(input, (_key, value: unknown) =>
      typeof value === "string" && value.length > MAX_DETAIL_TEXT
        ? `${value.slice(0, MAX_DETAIL_TEXT)}… (${value.length - MAX_DETAIL_TEXT} more characters)`
        : value,
    ) ?? "";
  return details.length > MAX_DETAILS ? `${details.slice(0, MAX_DETAILS)}…` : details;
}

/**
 * What a question about any of our own tools says when nothing names its app or mod. `tool` has no
 * server prefix. It never quotes what someone wrote; an edit's arguments go behind Show details.
 */
export function ownToolQuestion(tool: string, input?: unknown): string | undefined {
  const named = appToolQuestion(tool, undefined, input);
  if (named !== undefined) return named;
  const summary = summarizeAgentNativeToolCall(tool, input);
  if (summary === null) return resolveT3McpToolPresentation(tool, input)?.displayName;
  const details = typeof input === "object" && input !== null ? questionDetails(input) : "{}";
  return details === "{}" ? summary : `${summary}\n\n${details}`;
}

export interface ApprovalSummaryDetail {
  readonly summary: string;
  readonly rawDetail: string;
}

function tryParseJsonObject(text: string): Record<string, unknown> | null {
  const trimmed = text.trim();
  if (!trimmed.startsWith("{")) return null;
  try {
    const parsed: unknown = JSON.parse(trimmed);
    return typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

function extractTruncatedStringField(text: string, field: string): string | null {
  const match = new RegExp(`"${field}"\\s*:\\s*"([^"\\\\]{1,120})"`).exec(text);
  return match?.[1] ?? null;
}

export function splitApprovalSummaryDetail(
  detail: string | null | undefined,
): ApprovalSummaryDetail | null {
  if (!detail) return null;
  const trimmed = detail.trim();
  if (!trimmed) return null;

  // Format emitted by Pi / Claude bridges: "<plain-language summary>\n\n{...}"
  const separatorIndex = trimmed.indexOf("\n\n");
  if (separatorIndex > 0) {
    const head = trimmed.slice(0, separatorIndex).trim();
    const rest = trimmed.slice(separatorIndex + 2).trim();
    if (
      head.length > 0 &&
      head.length <= 240 &&
      !head.includes("\n") &&
      !head.startsWith("{") &&
      !head.startsWith("[") &&
      (rest.startsWith("{") || rest.startsWith("["))
    ) {
      return { summary: head, rawDetail: detail };
    }
  }

  // Format emitted by providers as "<toolName>: {...}"
  const prefixed = /^([A-Za-z0-9_.:/-]+):\s*(\{[\s\S]*)$/.exec(trimmed);
  if (prefixed) {
    const toolName = prefixed[1]!;
    const jsonPart = prefixed[2]!;
    const parsed = tryParseJsonObject(jsonPart);
    const summary = summarizeAgentNativeToolCall(
      toolName,
      parsed ?? {
        ...(extractTruncatedStringField(jsonPart, "app")
          ? { app: extractTruncatedStringField(jsonPart, "app") }
          : {}),
        ...(extractTruncatedStringField(jsonPart, "tool")
          ? { tool: extractTruncatedStringField(jsonPart, "tool") }
          : {}),
      },
    );
    if (summary) return { summary, rawDetail: detail };
  }

  // Raw JSON payload without a summary prefix (e.g. agent_native_app_call writes or truncated canvas JSON)
  if (trimmed.startsWith("{")) {
    const parsed = tryParseJsonObject(trimmed);
    if (parsed) {
      if (typeof parsed.app === "string" && typeof parsed.tool === "string") {
        const summary = summarizeAgentNativeToolCall("agent_native_app_call", parsed);
        if (summary) return { summary, rawDetail: detail };
      }
      if (Array.isArray(parsed.elements)) {
        const summary = summarizeAgentNativeToolCall("agent_native_create_content", parsed);
        if (summary) return { summary, rawDetail: detail };
      }
      if (Array.isArray(parsed.updates)) {
        const summary = summarizeAgentNativeToolCall("agent_native_update_elements", parsed);
        if (summary) return { summary, rawDetail: detail };
      }
      if (
        typeof parsed.target === "string" &&
        (typeof parsed.name === "string" ||
          typeof parsed.fill === "string" ||
          typeof parsed.opacity === "number")
      ) {
        const summary = summarizeAgentNativeToolCall("agent_native_edit_selection", parsed);
        if (summary) return { summary, rawDetail: detail };
      }
    } else {
      const app = extractTruncatedStringField(trimmed, "app");
      const tool = extractTruncatedStringField(trimmed, "tool");
      if (app && tool) {
        const summary = summarizeAgentNativeToolCall("agent_native_app_call", { app, tool });
        if (summary) return { summary, rawDetail: detail };
      }
      if (/"target"\s*:/.test(trimmed) && /"elements"\s*:\s*\[/.test(trimmed)) {
        return { summary: "Add editable objects to the canvas.", rawDetail: detail };
      }
    }
  }

  return null;
}
