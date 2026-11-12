import { describe, expect, it } from "vite-plus/test";

import { approvalRequestFromToolData } from "./toolApprovalRequest";

describe("approvalRequestFromToolData", () => {
  const pending = {
    status: "needs_approval",
    verificationUrl: "https://labs.agent-native.com/approve?code=abc",
    message: "Show the user this link and ask them to sign in to Mail and approve access.",
  };

  it("reads a pending approval from the tool result itself", () => {
    expect(approvalRequestFromToolData(pending)).toEqual({
      url: "https://labs.agent-native.com/approve?code=abc",
      message: pending.message,
      appName: null,
      actionName: null,
      preCleared: false,
    });
  });

  it("reads an action an app held for review, with the action's name", () => {
    expect(
      approvalRequestFromToolData({
        status: "needs_approval",
        kind: "action",
        url: "https://labs.agent-native.com/mail-2/_agent-native/mcp/approvals/0c8e018d-7c52-41f4-8ae9-79e8532eaff0",
        actionName: "manage-gmail-thread",
        expiresAt: 1_800_000_000_000,
        appName: "Mail",
        message: "Mail is waiting for the user to approve manage-gmail-thread.",
      }),
    ).toMatchObject({
      appName: "Mail",
      actionName: "manage-gmail-thread",
      preCleared: false,
      expiresAt: 1_800_000_000_000,
    });
    expect(
      approvalRequestFromToolData({
        status: "needs_approval",
        kind: "action",
        preCleared: true,
        url: "https://labs.agent-native.com/mail-2/_agent-native/mcp/approvals/0c8e018d-7c52-41f4-8ae9-79e8532eaff0",
        actionName: "manage-gmail-thread",
      }),
    ).toMatchObject({ preCleared: true });
  });

  it.each([undefined, null, "1800000000000", Number.NaN, Number.POSITIVE_INFINITY])(
    "ignores an absent or invalid expiry: %s",
    (expiresAt) => {
      expect(approvalRequestFromToolData({ ...pending, expiresAt })?.expiresAt).toBeUndefined();
    },
  );

  it("reads it from a nested approval field, and keeps the app name when one is given", () => {
    expect(
      approvalRequestFromToolData({ approval: { ...pending, appName: "Mail" }, appName: "Mail" }),
    ).toEqual({
      url: pending.verificationUrl,
      message: pending.message,
      appName: "Mail",
      actionName: null,
      preCleared: false,
    });
  });

  it("reads it from a tool row whose output is an MCP result with JSON text", () => {
    expect(
      approvalRequestFromToolData({
        input: { app: "mail" },
        output: {
          content: [{ type: "text", text: JSON.stringify(pending) }],
          structuredContent: null,
        },
      })?.url,
    ).toBe(pending.verificationUrl);
  });

  it("reads the same JSON delivered as text", () => {
    expect(approvalRequestFromToolData(JSON.stringify(pending))?.url).toBe(pending.verificationUrl);
  });

  it("returns nothing for a connected app, a missing link, a non-http link or junk", () => {
    expect(approvalRequestFromToolData({ status: "connected" })).toBeNull();
    expect(approvalRequestFromToolData({ status: "needs_approval" })).toBeNull();
    expect(
      approvalRequestFromToolData({
        status: "needs_approval",
        verificationUrl: "javascript:alert(1)",
      }),
    ).toBeNull();
    expect(approvalRequestFromToolData("not json")).toBeNull();
    expect(approvalRequestFromToolData(null)).toBeNull();
    expect(approvalRequestFromToolData([pending])).toBeNull();
  });
});

it("parses a server-owned exact-call approval without a URL", () => {
  const result = {
    status: "needs_approval",
    kind: "desktop_action",
    id: "approval-1",
    app: "calendar",
    appName: "Calendar",
    tool: "invite-event-participants",
    arguments: { attendees: "a@example.com" },
    expiresAt: 300000,
    message: "Stop here",
  };
  expect(approvalRequestFromToolData({ structuredContent: result })).toMatchObject({
    desktopAction: {
      id: result.id,
      app: result.app,
      tool: result.tool,
      arguments: result.arguments,
    },
    actionName: result.tool,
    preCleared: false,
    expiresAt: result.expiresAt,
  });
  expect(approvalRequestFromToolData({ ...result, expiresAt: "tomorrow" })).toBeNull();
});
