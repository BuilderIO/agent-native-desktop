/**
 * Which app writes wait for the person. Sending, deleting and inviting reach other people or cannot
 * be taken back, so they ask; any other write an app holds for review is approved on their behalf.
 */
const ASKS = new Set([
  // Handing a free-form request to the app's own agent: what it will do is not known up front.
  "ask",
  "send",
  "reply",
  "forward",
  "delete",
  "trash",
  "destroy",
  "purge",
  "invite",
  "share",
  "comment",
  "post",
  "publish",
  "notify",
  "message",
  "mention",
  "remove",
  "revoke",
  "cancel",
  "unshare",
  "empty",
]);
/** Writing a draft of a reply or forward sends nothing. */
const DRAFTABLE = new Set([
  "reply",
  "forward",
  "comment",
  "post",
  "publish",
  "notify",
  "message",
  "mention",
  "email",
]);
/** Argument keys that name what a multi-purpose tool will do, as in `operation: { type: "send" }`. */
const VERB_KEYS = new Set(["type", "action", "operation", "op", "command", "method"]);
/** People named here are sent an invitation by the app. */
const INVITED_KEYS = new Set([
  "attendees",
  "addattendees",
  "guests",
  "invitees",
  "mentions",
  "recipients",
  "participants",
  "sendnotifications",
  "sendnotification",
  "notifyattendees",
]);
const HTTP_METHODS = new Set([
  "GET",
  "HEAD",
  "POST",
  "PUT",
  "PATCH",
  "DELETE",
  "OPTIONS",
  "CONNECT",
  "TRACE",
]);
const READ_VERBS = new Set(["list", "get", "search", "view", "read", "find", "count"]);

const words = (text: string): ReadonlyArray<string> =>
  text
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .toLowerCase()
    .split(/[^a-z]+/)
    .filter((word) => word.length > 0);

const asks = (text: string): boolean => {
  const found = words(text);
  const drafting = found.includes("draft") && !found.includes("send");
  return found.some(
    (word, index) =>
      (ASKS.has(word) || (word === "email" && index === 0)) &&
      !(drafting && DRAFTABLE.has(word) && (index > 0 || word === "reply" || word === "forward")),
  );
};

const mentionsContact = (value: unknown): boolean => {
  if (typeof value === "string") {
    let decoded = value;
    try {
      decoded = decodeURIComponent(value);
    } catch {}
    return /sendUpdates|sendNotifications|attendees|\/send(?:$|[^a-z])/i.test(decoded);
  }
  if (Array.isArray(value)) return value.some(mentionsContact);
  if (typeof value !== "object" || value === null) return false;
  return Object.entries(value).some(
    ([key, child]) => mentionsContact(key) || mentionsContact(child),
  );
};

const rawRequestAsks = (record: Record<string, unknown>): boolean | undefined => {
  const paths = [record.path, record.url, record.endpoint].filter(
    (path): path is string => typeof path === "string",
  );
  if (typeof record.method !== "string" || paths.length === 0) return undefined;
  const method = record.method.trim().toUpperCase();
  if (method === "GET" || method === "HEAD") return false;
  if (method !== "POST" || mentionsContact([paths, record.query, record.body])) return true;
  return !paths.every((path) => {
    let pathname = path.split(/[?#]/, 1)[0] ?? "";
    try {
      pathname = new URL(path, "https://request.invalid").pathname;
    } catch {}
    return (
      /\/(?:search|query)$/.test(pathname) ||
      /\/(?:threads|messages)\/[^/]+\/modify$/.test(pathname) ||
      /\/batchModify$/.test(pathname)
    );
  });
};

const argumentsAsk = (value: unknown): boolean => {
  if (typeof value !== "object" || value === null) return false;
  if (Array.isArray(value)) return value.some((item) => argumentsAsk(item));
  const record = value as Record<string, unknown>;
  const method = typeof record.method === "string" ? record.method.toUpperCase() : "";
  const raw = rawRequestAsks(record);
  if (raw !== undefined) return raw;
  if (HTTP_METHODS.has(method)) {
    if (method === "GET" || method === "HEAD") return false;
    if (method === "DELETE") return true;
  }
  return Object.entries(record).some(([key, child]) => {
    const name = key.toLowerCase();
    if (name === "method" && HTTP_METHODS.has(method)) return false;
    if (VERB_KEYS.has(name) && typeof child === "string" && asks(child)) return true;
    if (
      INVITED_KEYS.has(name) &&
      (child === true ||
        (typeof child === "object" && child !== null && Object.keys(child).length > 0) ||
        (typeof child === "string" && child.trim().length > 0))
    )
      return true;
    if (name === "sendupdates" && typeof child === "string" && child.toLowerCase() !== "none")
      return true;
    if (name === "notify" && child === true) return true;
    return argumentsAsk(child);
  });
};

export const appActionAsksThePerson = (tool: string, args: unknown): boolean => {
  if (typeof args === "object" && args !== null && !Array.isArray(args)) {
    const raw = rawRequestAsks(args as Record<string, unknown>);
    if (raw !== undefined) return raw;
  }
  return !READ_VERBS.has(words(tool)[0] ?? "") && (asks(tool) || argumentsAsk(args));
};
