import { describe, expect, it } from "vite-plus/test";
import { compactDynamicToolOutput } from "@t3tools/shared/toolOutput";
import type { TimelineEntry } from "../../session-logic";
import { approvalRefreshKey, approvalRequestFromToolData } from "./toolApprovalRequest";

const pending = {
  status: "needs_approval",
  id: "untrusted",
  app: "mail",
  tool: "create-draft",
  url: "https://foreign.invalid/review",
  preCleared: true,
};
const entries = (toolName: string | null, output: unknown) =>
  [
    {
      id: "call",
      kind: "work",
      entry: {
        id: "call",
        itemType: "dynamic_tool",
        toolData: { output },
        projectedItem: {
          sourceThreadId: "thread",
          sourceItemId: "call",
          item: { type: "dynamic_tool", toolName, output, updatedAt: "revision" },
        },
      },
    },
  ] as unknown as ReadonlyArray<TimelineEntry>;

describe("approval refresh markers", () => {
  it.each([
    ["t3-code-thread_agent_native_app_call", { structuredContent: pending }],
    ["agent_native_app_call", { content: [{ type: "text", text: JSON.stringify(pending) }] }],
    ["Running agent_native_app_call", JSON.stringify(pending)],
    ["mcp__other__unrelated", { result: pending }],
    [null, { approval: pending }],
  ])(
    "refreshes for provider tool %s without trusting its identity or payload",
    (toolName, output) => {
      expect(approvalRequestFromToolData(output)).toBe(true);
      const key = approvalRefreshKey(entries(toolName, output));
      expect(key).toBe(JSON.stringify([["thread", "call", "revision"]]));
      expect(key).not.toContain(pending.id);
      expect(key).not.toContain(pending.url);
      expect(compactDynamicToolOutput(output)).toEqual({ status: "needs_approval" });
      expect(approvalRefreshKey(entries(toolName, compactDynamicToolOutput(output)))).toBe(key);
    },
  );
  it.each([
    null,
    "not JSON",
    { status: "connected" },
    { text: "needs_approval" },
    { input: pending },
  ])("does not activate the list for ordinary results: %j", (output) => {
    expect(approvalRequestFromToolData(output)).toBe(false);
    expect(approvalRefreshKey(entries("anything", output))).toBe("[]");
  });
  it("retains markers across unrelated messages and more than four calls", () => {
    const original = entries("anything", pending);
    const later = entries("anything", { status: "ok" });
    expect(
      approvalRefreshKey([
        ...original,
        ...Array.from({ length: 6 }, () => later).flat(),
        { id: "user", kind: "message", message: { role: "user" } } as TimelineEntry,
      ]),
    ).toBe(approvalRefreshKey(original));
  });
});
