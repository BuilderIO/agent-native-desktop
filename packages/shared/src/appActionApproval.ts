import type { PendingAppActionApproval } from "@t3tools/contracts";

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
  // Summaries are bounded; the disclosure retains the entire server call.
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

export function appActionApprovalHeadline(
  request: Pick<PendingAppActionApproval, "app" | "tool" | "arguments">,
) {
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

function approvalArguments(args: unknown) {
  try {
    return JSON.stringify(args, null, 2) ?? String(args);
  } catch {
    return "Arguments could not be displayed as JSON.";
  }
}

export function describeAppActionApproval(
  request: Pick<PendingAppActionApproval, "app" | "tool" | "arguments" | "kind">,
) {
  const appName =
    readableApprovalId(request.app).replace(/\b\w/g, (letter) => letter.toUpperCase()) || "App";
  const fields = approvalFields(request.arguments);
  const details: { label: string; value: string }[] = [];
  const add = (label: string, value: string) => {
    if (value) details.push({ label, value });
  };
  const field = (...names: string[]) => firstField(fields, names);
  const text = (value: unknown) => (typeof value === "string" ? shortText(value) : "");
  add("To", approvalPeople(field("to", "recipients")).detail);
  add("Cc", approvalPeople(field("cc")).detail);
  add("Bcc", approvalPeople(field("bcc")).detail);
  add(
    "Guests",
    approvalPeople(
      field("attendees", "addattendees", "guests", "invitees", "participants", "emails"),
    ).detail,
  );
  add("Subject", text(field("subject")));
  add("Title", text(field("title", "summary")));
  add("Message", text(field("message", "bodytext", "body", "text", "content", "description")));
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
    headline: appActionApprovalHeadline(request),
    details,
    technical: { tool: request.tool, arguments: approvalArguments(request.arguments) },
  };
}
