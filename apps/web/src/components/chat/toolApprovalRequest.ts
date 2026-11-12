/**
 * An app connection that is waiting on the user. The Agent-Native app tools answer
 * `needs_approval` with the link the person has to open, and the agent is told to show it; if the
 * thread only prints that as tool text, the request is easy to miss and the agent has been known to
 * call it a temporary error. The timeline renders it as a card from this shape.
 */
export interface ToolApprovalRequest {
  readonly desktopAction?: {
    readonly id: string;
    readonly app: string;
    readonly tool: string;
    readonly arguments: unknown;
  };
  readonly url: string;
  readonly message: string | null;
  readonly appName: string | null;
  /** Set when an app held one action for review, rather than asking to be connected. */
  readonly actionName: string | null;
  /** A held action the desktop approves for the person, without showing them a button. */
  readonly preCleared: boolean;
  readonly expiresAt?: number;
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
 * Every place a tool result has been seen to carry its payload: the value itself, a tool row's
 * `output`, an MCP result's `structuredContent`, and JSON delivered as a text block or a string.
 */
function* resultCandidates(value: unknown, depth = 0): Generator<Record<string, unknown>> {
  if (depth > 4) return;
  if (typeof value === "string") {
    try {
      yield* resultCandidates(JSON.parse(value), depth + 1);
    } catch {
      // Plain text is not a result payload.
    }
    return;
  }
  if (!isRecord(value)) return;
  yield value;
  for (const key of ["approval", "output", "result", "structuredContent"]) {
    if (key in value) yield* resultCandidates(value[key], depth + 1);
  }
  if (Array.isArray(value.content)) {
    for (const part of value.content) {
      if (isRecord(part) && typeof part.text === "string")
        yield* resultCandidates(part.text, depth + 1);
    }
  }
}

const APP_TOOL =
  /^(?:mcp__(?:t3-code|t3_code|t3code|agent-native|agent_native|agentnative)__|t3-code[._])(agent_native_app_call|agent_native_app_tools)$/;

export const isAppCallTool = (toolName: string | null | undefined): boolean =>
  APP_TOOL.exec(toolName ?? "")?.[1] === "agent_native_app_call";

export function approvalRequestFromToolData(
  toolData: unknown,
  toolName: string | null | undefined,
): ToolApprovalRequest | null {
  if (!APP_TOOL.test(toolName ?? "")) return null;
  const outerAppName =
    isRecord(toolData) && typeof toolData.appName === "string" && toolData.appName.length > 0
      ? toolData.appName
      : null;
  for (const candidate of resultCandidates(toolData)) {
    if (candidate.status !== "needs_approval") continue;
    if (
      (candidate.kind === "desktop_action" || candidate.kind === "action") &&
      !isAppCallTool(toolName)
    )
      continue;
    if (candidate.kind === "desktop_action") {
      if (
        typeof candidate.id !== "string" ||
        candidate.id.length === 0 ||
        typeof candidate.app !== "string" ||
        typeof candidate.tool !== "string" ||
        typeof candidate.expiresAt !== "number" ||
        !Number.isFinite(candidate.expiresAt) ||
        !isRecord(candidate.arguments)
      )
        continue;
      return {
        desktopAction: {
          id: candidate.id,
          app: candidate.app,
          tool: candidate.tool,
          arguments: candidate.arguments,
        },
        url: "",
        message: typeof candidate.message === "string" ? candidate.message : null,
        appName: typeof candidate.appName === "string" ? candidate.appName : candidate.app,
        actionName: candidate.tool,
        preCleared: false,
        expiresAt: candidate.expiresAt,
      };
    }
    const url = httpUrl(candidate.verificationUrl) ?? httpUrl(candidate.url);
    if (url === null) continue;
    const actionName =
      candidate.kind === "action" &&
      typeof candidate.actionName === "string" &&
      candidate.actionName.length > 0
        ? candidate.actionName
        : null;
    return {
      url,
      message:
        typeof candidate.message === "string" && candidate.message.length > 0
          ? candidate.message
          : null,
      appName:
        typeof candidate.appName === "string" && candidate.appName.length > 0
          ? candidate.appName
          : outerAppName,
      actionName,
      preCleared: actionName !== null && candidate.preCleared === true,
      ...(typeof candidate.expiresAt === "number" && Number.isFinite(candidate.expiresAt)
        ? { expiresAt: candidate.expiresAt }
        : {}),
    };
  }
  return null;
}
