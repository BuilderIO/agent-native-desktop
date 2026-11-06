/**
 * An app connection that is waiting on the user. The Agent-Native app tools answer
 * `needs_approval` with the link the person has to open, and the agent is told to show it; if the
 * thread only prints that as tool text, the request is easy to miss and the agent has been known to
 * call it a temporary error. The timeline renders it as a card from this shape.
 */
export interface ToolApprovalRequest {
  readonly url: string;
  readonly message: string | null;
  readonly appName: string | null;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const httpUrl = (value: unknown): string | null => {
  if (typeof value !== "string") return null;
  try {
    const parsed = new URL(value);
    return parsed.protocol === "https:" || parsed.protocol === "http:" ? parsed.href : null;
  } catch {
    return null;
  }
};

/**
 * Reads a needs-approval request out of a tool result, in any of the shapes the agent tools have
 * used: the result itself, a nested `approval` field, or the same JSON delivered as text.
 * Anything that is not a pending approval with a real http(s) link returns null.
 */
export function approvalRequestFromToolData(toolData: unknown): ToolApprovalRequest | null {
  let value = toolData;
  if (typeof value === "string") {
    try {
      value = JSON.parse(value);
    } catch {
      return null;
    }
  }
  if (!isRecord(value)) return null;
  const nested = isRecord(value.approval) ? value.approval : value;
  if (nested.status !== "needs_approval") return null;
  const url = httpUrl(nested.verificationUrl) ?? httpUrl(nested.url);
  if (url === null) return null;
  const message =
    typeof nested.message === "string" && nested.message.length > 0 ? nested.message : null;
  const appName =
    typeof nested.appName === "string" && nested.appName.length > 0
      ? nested.appName
      : typeof value.appName === "string" && value.appName.length > 0
        ? value.appName
        : null;
  return { url, message, appName };
}
