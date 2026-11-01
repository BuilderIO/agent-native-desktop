import * as NodeCrypto from "node:crypto";
import type { CallerBroker, CallerContext, Credential } from "../../runtime/core.ts";
import type { createChromeClient } from "./client.ts";

export const CHROME_MCP_VERSION = "1.12.0";
export const chromeTools = [
  "chrome_list_tabs",
  "chrome_read_page",
  "chrome_act",
  "chrome_screenshot",
] as const;
export type ChromeTool = (typeof chromeTools)[number];
type Client = ReturnType<typeof createChromeClient>;
export type ChromeOperation = { name: string; args: Record<string, unknown> };
const str = (v: unknown, max = 4096): v is string =>
  typeof v === "string" && v.length > 0 && v.length <= max;
function operation(tool: ChromeTool, input: unknown): ChromeOperation {
  if (!input || typeof input !== "object" || Array.isArray(input))
    throw new Error("Invalid Chrome operation");
  const value = input as Record<string, unknown>;
  if (tool === "chrome_list_tabs") {
    if (Object.keys(value).length) throw new Error("Invalid Chrome operation");
    return { name: "list_pages", args: {} };
  }
  const pageId = value.pageId;
  if (!Number.isSafeInteger(pageId) || (pageId as number) < 1) throw new Error("Invalid page ID");
  if (tool !== "chrome_act") {
    if (Object.keys(value).some((k) => k !== "pageId")) throw new Error("Invalid Chrome operation");
    return {
      name: tool === "chrome_read_page" ? "take_snapshot" : "take_screenshot",
      args: { pageId },
    };
  }
  const kind = value.kind;
  if (
    kind === "click" &&
    Object.keys(value).every((k) => ["kind", "pageId", "uid"].includes(k)) &&
    str(value.uid, 200)
  )
    return { name: "click", args: { pageId, uid: value.uid } };
  if (
    kind === "fill" &&
    Object.keys(value).every((k) => ["kind", "pageId", "uid", "value"].includes(k)) &&
    str(value.uid, 200) &&
    typeof value.value === "string" &&
    value.value.length <= 4096
  )
    return { name: "fill", args: { pageId, uid: value.uid, value: value.value } };
  if (
    kind === "press_key" &&
    Object.keys(value).every((k) => ["kind", "pageId", "key"].includes(k)) &&
    str(value.key, 100)
  )
    return { name: "press_key", args: { pageId, key: value.key } };
  if (
    kind === "navigate_page" &&
    Object.keys(value).every((k) => ["kind", "pageId", "url"].includes(k)) &&
    str(value.url)
  ) {
    const url = new URL(value.url);
    if (!["http:", "https:"].includes(url.protocol) || url.username || url.password)
      throw new Error("Invalid URL");
    return { name: "navigate_page", args: { pageId, type: "url", url: url.href } };
  }
  throw new Error("Invalid Chrome operation");
}
function capability(tool: ChromeTool, op: ChromeOperation) {
  return NodeCrypto.createHash("sha256")
    .update(JSON.stringify([tool, op]))
    .digest("hex");
}
/** Create only from host-owned configuration. Missing host, broker, or opt-in omits the tools. */
export function createChromeToolkit(options: {
  enabled?: boolean;
  broker?: CallerBroker;
  client?: Client;
  // Host checks that this caller is authorized for the normal Chrome profile.
  policy?: (
    context: CallerContext,
    operation: ChromeOperation,
    signal: AbortSignal,
  ) => Promise<boolean>;
}) {
  if (options.enabled !== true || !options.broker || !options.client || !options.policy)
    return undefined;
  const broker = options.broker,
    client = options.client,
    policy = options.policy;
  let queue: Promise<void> = Promise.resolve();
  let closed = false;
  const approvedInputs = new Map<
    string,
    {
      digest: string;
      expiresAt: number;
      tool: ChromeTool;
      operation: ChromeOperation;
      context: CallerContext;
    }
  >();
  const revoke = (id: string) => {
    const entry = approvedInputs.get(id);
    if (!entry) return;
    approvedInputs.delete(id);
    const denied = broker.approvals.decide(id, false);
    if (denied.status !== "ok")
      broker.approvals.consume(id, entry.context, `chrome.${entry.tool}@1`);
  };
  return {
    tools: chromeTools,
    async request(credential: Credential, tool: ChromeTool, input: unknown) {
      if (closed) return { status: "unavailable" as const };
      if (!chromeTools.includes(tool)) return { status: "invalid" as const };
      let op: ChromeOperation;
      try {
        op = operation(tool, input);
      } catch {
        return { status: "invalid" as const };
      }
      for (const [id, entry] of approvedInputs) if (entry.expiresAt <= Date.now()) revoke(id);
      if (approvedInputs.size >= 1000) return { status: "unavailable" as const };
      const result = await broker.request(credential, `chrome.${tool}@1`);
      if (result.status === "ok")
        approvedInputs.set(result.value.id, {
          digest: capability(tool, op),
          expiresAt: result.value.expiresAt,
          tool,
          operation: op,
          context: result.value.context,
        });
      if (closed && result.status === "ok") {
        revoke(result.value.id);
        return { status: "unavailable" as const };
      }
      return result;
    },
    // For the trusted host approval UI only; never expose this as an MCP tool.
    approvalDetails(id: string) {
      const entry = approvedInputs.get(id);
      if (!entry || entry.expiresAt <= Date.now()) {
        revoke(id);
        return undefined;
      }
      return structuredClone({ tool: entry.tool, operation: entry.operation });
    },
    async execute(credential: Credential, tool: ChromeTool, approvalId: string, input: unknown) {
      if (closed) return { status: "unavailable" as const };
      if (!chromeTools.includes(tool)) return { status: "invalid" as const };
      let op: ChromeOperation;
      try {
        op = operation(tool, input);
      } catch {
        return { status: "invalid" as const };
      }
      const digest = approvedInputs.get(approvalId);
      if (!digest || digest.expiresAt <= Date.now() || digest.digest !== capability(tool, op)) {
        revoke(approvalId);
        return { status: "denied" as const };
      }
      approvedInputs.delete(approvalId);
      return broker.execute(credential, `chrome.${tool}@1`, approvalId, async (context, signal) => {
        const run = async () => {
          if (signal.aborted || !(await policy(context, op, signal)) || signal.aborted)
            throw new Error("Chrome scope unavailable");
          const result = await client.call(op.name, op.args, signal);
          if (signal.aborted || !(await policy(context, op, signal)) || signal.aborted)
            throw new Error("Chrome scope unavailable");
          if (
            result &&
            typeof result === "object" &&
            "isError" in result &&
            result.isError === true
          )
            throw new Error("Chrome operation failed");
          return result;
        };
        const result = queue.then(run);
        queue = result.then(
          () => {},
          () => {},
        );
        return result;
      });
    },
    close: () => {
      closed = true;
      for (const id of approvedInputs.keys()) revoke(id);
      client.close();
    },
  };
}
