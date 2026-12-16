/**
 * Which app writes wait for the person. Sending, deleting and inviting reach other people or cannot
 * be taken back, so they ask. A review the app itself holds always needs the person's approval.
 */
import type { AgentNativeAppTool } from "./AgentNativeAppClient.ts";
import { PANE_TAB_TOOLS } from "./appNavigate.ts";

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
  // Polling a request's status (ask_app_status) reads; it does not hand the app a new request.
  if (found.at(-1) === "status") return false;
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
  const fields = Object.entries(record).map(([key, value]) => [key.toLowerCase(), value] as const);
  const paths = fields
    .filter(([key]) => ["path", "url", "endpoint"].includes(key))
    .map(([, value]) => value)
    .filter((path): path is string => typeof path === "string");
  const methods = fields
    .filter(([key]) => key === "method")
    .map(([, value]) => value)
    .filter((method): method is string => typeof method === "string");
  if (methods.length === 0 || paths.length === 0) return undefined;
  return methods.some((value) => {
    const method = value.trim().toUpperCase();
    if (method === "GET" || method === "HEAD") return false;
    if (
      method !== "POST" ||
      mentionsContact([
        paths,
        fields.filter(([key]) => key === "query" || key === "body").map(([, child]) => child),
      ])
    )
      return true;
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
  });
};

const argumentsAsk = (value: unknown): boolean => {
  if (typeof value !== "object" || value === null) return false;
  if (Array.isArray(value)) return value.some((item) => argumentsAsk(item));
  const record = value as Record<string, unknown>;
  return Object.entries(record).some(([key, child]) => {
    const name = key.toLowerCase();
    if (
      name === "method" &&
      typeof child === "string" &&
      HTTP_METHODS.has(child.trim().toUpperCase())
    )
      return false;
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

const rawWriteAsks = (value: unknown): boolean => {
  if (typeof value !== "object" || value === null) return false;
  if (Array.isArray(value)) return value.some(rawWriteAsks);
  return (
    rawRequestAsks(value as Record<string, unknown>) === true ||
    Object.values(value).some(rawWriteAsks)
  );
};

export const appToolIsUndeclaredWrite = (
  tools: ReadonlyArray<AgentNativeAppTool> | undefined,
  tool: string,
): boolean => {
  if (PANE_TAB_TOOLS.has(tool)) return false;
  if (tools === undefined) return !READ_VERBS.has(words(tool)[0] ?? "");
  const listed = tools.find((candidate) => candidate.name === tool);
  return (
    listed !== undefined &&
    listed.annotations?.readOnlyHint !== true &&
    listed.annotations?.destructiveHint === true &&
    listed.annotations?.["agent-native/declaresApproval"] !== true
  );
};

export const appActionAsksThePerson = (tool: string, args: unknown): boolean =>
  (!READ_VERBS.has(words(tool)[0] ?? "") && (asks(tool) || argumentsAsk(args))) ||
  rawWriteAsks(args);
