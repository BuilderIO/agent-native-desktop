import { describe, expect, it } from "vite-plus/test";
import { appActionApprovalHeadline } from "./appActionApproval.ts";

describe("app approval summary privacy", () => {
  it("ignores recipient-like fields inside message bodies and metadata", () => {
    const request = {
      app: "mail",
      tool: "send-email",
      arguments: {
        body: { to: "PRIVATE MESSAGE", subject: "PRIVATE SUBJECT" },
        metadata: { to: "PRIVATE METADATA" },
      },
    };
    expect(appActionApprovalHeadline(request)).toBe("Send an email");
    expect(
      appActionApprovalHeadline({
        ...request,
        arguments: {
          operation: {
            type: "send",
            to: [{ name: "Steve", email: "steve@example.com" }],
            body: "PRIVATE MESSAGE",
          },
        },
      }),
    ).toBe("Send an email to Steve");
    expect(
      appActionApprovalHeadline({ app: "a".repeat(400), tool: "unknown", arguments: {} }).length,
    ).toBeLessThanOrEqual(200);
  });
});
