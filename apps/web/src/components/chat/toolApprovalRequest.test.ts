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
    });
  });

  it("reads it from a nested approval field, and keeps the app name when one is given", () => {
    expect(
      approvalRequestFromToolData({ approval: { ...pending, appName: "Mail" }, appName: "Mail" }),
    ).toEqual({ url: pending.verificationUrl, message: pending.message, appName: "Mail" });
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
