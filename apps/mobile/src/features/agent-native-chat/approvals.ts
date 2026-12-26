import type { AgentApprovalRequest, AgentThreadState } from "@agent-native/agentkit";
import { describeAppActionApproval } from "@t3tools/client-runtime/app-action-approval";
import { RuntimeRequestId } from "@t3tools/contracts/baseSchemas";
import {
  type ProviderApprovalDecision,
  type ProviderApprovalOption,
} from "@t3tools/contracts/providerPolicy";
import { msg } from "gt-react-native";

import { m } from "../../i18n/messages";
import type { PendingApproval } from "@t3tools/client-runtime/work-log/thread-feed";

export interface HostedPendingApproval {
  readonly approval: PendingApproval;
  readonly runId: string | null;
  readonly approveOptionId?: string;
  readonly denyOptionId?: string;
}

const DEFAULT_APPROVAL_TITLE = "Approve this tool call?";
const APP_CALL_TOOL_PATTERN = /(?:^|[.\s_])agent_native_app_call$/i;
const TERMINAL_RUN_STATUSES = new Set(["completed", "failed", "cancelled"]);

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function nonEmptyString(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function extractToolPayload(request: AgentApprovalRequest): {
  readonly app: string;
  readonly tool: string;
  readonly args: unknown;
} {
  const meta = asRecord(request.metadata);
  const rawToolName = nonEmptyString(meta?.toolName);
  const metaApp = nonEmptyString(meta?.app) ?? nonEmptyString(meta?.appId);
  const rawInput = meta?.input;
  const inputRecord = asRecord(rawInput);

  if (rawToolName && APP_CALL_TOOL_PATTERN.test(rawToolName) && inputRecord) {
    const wrappedTool = nonEmptyString(inputRecord.tool) ?? "";
    const wrappedApp = nonEmptyString(inputRecord.app) ?? metaApp ?? "";
    const wrappedArgs = "arguments" in inputRecord ? inputRecord.arguments : inputRecord;
    return { app: wrappedApp, tool: wrappedTool, args: wrappedArgs };
  }

  return {
    app: metaApp ?? "",
    tool: rawToolName ?? "",
    args: rawInput,
  };
}

function toHostedPendingApproval(
  request: AgentApprovalRequest,
  runId: string | null,
  createdAt: string,
): HostedPendingApproval {
  const { app, tool, args } = extractToolPayload(request);
  const described = tool
    ? describeAppActionApproval(
        {
          app: app || "Agent Native",
          tool,
          arguments: args,
          kind: "desktop_action",
        },
        m,
      )
    : null;

  const rawTitle = request.title?.trim() ?? "";
  const hasSpecificTitle = rawTitle.length > 0 && rawTitle !== DEFAULT_APPROVAL_TITLE;
  const headline = hasSpecificTitle
    ? rawTitle
    : (described?.headline ?? (rawTitle || m(msg("Approval needed"))));

  const detail =
    described && described.details.length > 0
      ? described.details.map((entry) => `${entry.label}: ${entry.value}`).join("\n")
      : undefined;

  const primaryOption = request.options?.find(
    (option) => option.kind === "primary" || option.id === "approve",
  );
  const dangerOption = request.options?.find(
    (option) => option.kind === "danger" || option.id === "deny" || option.id === "cancel",
  );

  const options: ReadonlyArray<ProviderApprovalOption> = [
    {
      decision: "accept",
      label: primaryOption?.label.trim() || m(msg("Approve")),
    },
    {
      decision: "decline",
      label: dangerOption?.label.trim() || m(msg("Deny")),
    },
  ];

  return {
    runId,
    ...(primaryOption ? { approveOptionId: primaryOption.id } : {}),
    ...(dangerOption ? { denyOptionId: dangerOption.id } : {}),
    approval: {
      requestId: RuntimeRequestId.make(request.id),
      requestKind: "permission",
      createdAt,
      appName: headline,
      ...(detail ? { detail } : {}),
      options,
      responseCapability: runId !== null ? "live" : "not_resumable",
    },
  };
}

/** Projects pending AgentKit approval requests into native T3 Code approval cards. */
export function threadPendingApprovals(thread: AgentThreadState): HostedPendingApproval[] {
  const approvals = thread.approvals;
  if (!approvals) return [];

  const fallbackRunId =
    thread.activeRunIds.find((id) => thread.runs[id]?.status === "awaiting_approval") ?? null;

  const items: HostedPendingApproval[] = [];
  for (const [approvalId, request] of Object.entries(approvals)) {
    if (!request) continue;
    const runId = thread.approvalRunIds?.[approvalId] ?? fallbackRunId;
    const run = runId ? thread.runs[runId] : undefined;
    if (run && TERMINAL_RUN_STATUSES.has(run.status)) continue;
    const createdAt = run?.startedAt ?? request.expiresAt ?? "";
    items.push(toHostedPendingApproval(request, runId, createdAt));
  }
  return items;
}

export function isApprovalAccepted(decision: ProviderApprovalDecision): boolean {
  return decision === "accept" || decision === "acceptForSession" || decision === "acceptAlways";
}
