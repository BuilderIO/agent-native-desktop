import type { AgentThreadState } from "@agent-native/agentkit";
import { describe, expect, it } from "vite-plus/test";

import { isApprovalAccepted, threadPendingApprovals } from "./approvals";

const thread = (overrides: Record<string, unknown>) =>
  ({
    id: "thread-1",
    messages: [],
    activeRunIds: [],
    runs: {},
    approvals: {},
    approvalRunIds: {},
    ...overrides,
  }) as unknown as AgentThreadState;

describe("threadPendingApprovals", () => {
  it("maps a hosted send-email approval request to a native PendingApproval card", () => {
    const state = thread({
      activeRunIds: ["run-1"],
      runs: {
        "run-1": {
          id: "run-1",
          status: "awaiting_approval",
          startedAt: "2026-11-28T10:00:00.000Z",
        },
      },
      approvals: {
        "ask-send-1": {
          id: "ask-send-1",
          title: "Approve this tool call?",
          kind: "approval",
          description: "send-email · call_123",
          metadata: {
            toolName: "send-email",
            toolCallId: "call_123",
            input: {
              to: "alex@acme.com",
              subject: "Re: Board Deck",
              body: "Looks great, send it over.",
            },
          },
        },
      },
      approvalRunIds: {
        "ask-send-1": "run-1",
      },
    });

    const items = threadPendingApprovals(state);
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({
      runId: "run-1",
      approval: {
        requestId: "ask-send-1",
        requestKind: "permission",
        createdAt: "2026-11-28T10:00:00.000Z",
        appName: "Send an email to alex@acme.com",
        detail: "To: alex@acme.com\nSubject: Re: Board Deck\nMessage: Looks great, send it over.",
        responseCapability: "live",
        options: [
          { decision: "accept", label: "Approve" },
          { decision: "decline", label: "Deny" },
        ],
      },
    });
  });

  it("unwraps agent_native_app_call payloads such as calendar event deletions", () => {
    const state = thread({
      activeRunIds: ["run-2"],
      runs: {
        "run-2": { id: "run-2", status: "awaiting_approval" },
      },
      approvals: {
        "ask-cal-1": {
          id: "ask-cal-1",
          title: "Approve this tool call?",
          kind: "approval",
          metadata: {
            toolName: "agent_native_app_call",
            input: {
              app: "calendar",
              tool: "delete-event",
              arguments: {
                title: "Q4 Planning",
                start: "2026-12-01T15:00:00.000Z",
              },
            },
          },
        },
      },
      approvalRunIds: { "ask-cal-1": "run-2" },
    });

    const [item] = threadPendingApprovals(state);
    expect(item?.approval.appName).toBe("Delete this event");
    expect(item?.approval.detail).toContain("Title: Q4 Planning");
    expect(item?.approval.detail).toContain("When:");
  });

  it("preserves explicit titles and custom option labels/ids from the server", () => {
    const state = thread({
      activeRunIds: ["run-3"],
      runs: {
        "run-3": { id: "run-3", status: "awaiting_approval" },
      },
      approvals: {
        "ask-custom": {
          id: "ask-custom",
          title: "Send reply to Jordan?",
          description: "mail_reply · call_999",
          options: [
            { id: "send-now", label: "Send now", kind: "primary" },
            { id: "cancel-send", label: "Cancel", kind: "danger" },
          ],
          metadata: {
            toolName: "mail_reply",
            toolCallId: "call_999",
          },
        },
      },
      approvalRunIds: { "ask-custom": "run-3" },
    });

    const [item] = threadPendingApprovals(state);
    expect(item?.approval.detail).toBeUndefined();
    expect(item).toMatchObject({
      runId: "run-3",
      approveOptionId: "send-now",
      denyOptionId: "cancel-send",
      approval: {
        appName: "Send reply to Jordan?",
        options: [
          { decision: "accept", label: "Send now" },
          { decision: "decline", label: "Cancel" },
        ],
      },
    });
  });

  it("skips approvals for terminal runs and marks orphaned approvals not_resumable", () => {
    const state = thread({
      runs: {
        "run-done": { id: "run-done", status: "completed" },
      },
      approvals: {
        "stale-1": { id: "stale-1", title: "Already finished" },
        "orphan-1": {
          id: "orphan-1",
          title: "Pending without run",
          metadata: { input: { channel: "#general", message: "Shipped" } },
        },
      },
      approvalRunIds: {
        "stale-1": "run-done",
      },
    });

    const items = threadPendingApprovals(state);
    expect(items).toHaveLength(1);
    expect(items[0]?.approval.detail).toBeUndefined();
    expect(items[0]).toMatchObject({
      runId: null,
      approval: {
        requestId: "orphan-1",
        appName: "Pending without run",
        responseCapability: "not_resumable",
      },
    });
  });

  it("maps accept variants to approve and decline/cancel to deny", () => {
    expect(isApprovalAccepted("accept")).toBe(true);
    expect(isApprovalAccepted("acceptForSession")).toBe(true);
    expect(isApprovalAccepted("acceptAlways")).toBe(true);
    expect(isApprovalAccepted("decline")).toBe(false);
    expect(isApprovalAccepted("cancel")).toBe(false);
  });
});
