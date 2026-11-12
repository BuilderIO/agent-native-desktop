import { describe, expect, it } from "vite-plus/test";
import type { OrchestrationV2TurnItem } from "@t3tools/contracts";
import { deriveTimelineEntriesFromVisibleTurnItems } from "../../session-logic";
import { makeStreamingTimelineFixture } from "../../test-fixtures";
import { approvalRefreshKey } from "./toolApprovalRequest";

const entries = (
  toolName: string | null,
  title: string | null = null,
  status: OrchestrationV2TurnItem["status"] = "completed",
) => {
  const row = makeStreamingTimelineFixture().visibleTurnItems.find(
    (row) => row.item.type === "dynamic_tool",
  )!;
  const item = row.item;
  if (item.type !== "dynamic_tool") throw new Error("Expected dynamic tool fixture");
  return deriveTimelineEntriesFromVisibleTurnItems({
    optimisticMessages: [],
    visibleTurnItems: [
      {
        ...row,
        item: { ...item, toolName, title, status, input: {}, output: undefined },
      },
    ],
  });
};

describe("approval refresh from projected tool identity", () => {
  it.each([
    ["Codex", "t3-code.agent_native_app_call", null],
    ["Claude", "mcp__t3-code__agent_native_app_call", null],
    ["OpenCode", "t3-code-thread_agent_native_app_call", null],
    ["OpenCode 2", "t3-code-123_agent_native_app_call", null],
    ["Cursor", "mcp__t3-code-thread__agent_native_app_call", null],
    ["ACP fallback", "Running agent_native_app_call", null],
    ["ACP bare", "agent_native_app_call", null],
    ["Grok (ACP)", "t3-code.agent_native_app_call", null],
    ["Antigravity (ACP)", "Running agent_native_app_call", null],
    ["ACP MCP", "t3-code.agent_native_app_call", null],
    ["title only", "other", "Running AGENT_NATIVE_APP_CALL"],
    ["title without name", null, "agent_native_app_call"],
  ])("refreshes %s without reading output", (_provider, toolName, title) => {
    const projected = entries(toolName, title);
    const work = projected[0];
    if (work?.kind !== "work") throw new Error("Expected projected work entry");
    Object.defineProperty(work.entry, "toolData", {
      get: () => {
        throw new Error("Read output");
      },
    });
    Object.defineProperty(work.entry.projectedItem!.item, "output", {
      get: () => {
        throw new Error("Read output");
      },
    });
    expect(approvalRefreshKey(projected)).not.toBe("[]");
  });

  it("changes only for matching calls and status transitions", () => {
    const running = entries("agent_native_app_call", null, "running");
    const waiting = entries("agent_native_app_call", null, "waiting");
    const completed = entries("agent_native_app_call");
    expect(approvalRefreshKey(running)).not.toBe(approvalRefreshKey(waiting));
    expect(approvalRefreshKey(completed)).not.toBe(approvalRefreshKey(waiting));
    expect(approvalRefreshKey([...completed, ...entries("unrelated")])).toBe(
      approvalRefreshKey(completed),
    );
    expect(approvalRefreshKey([...completed, ...completed])).not.toBe(
      approvalRefreshKey(completed),
    );
  });

  it("memoizes immutable timeline arrays, including threads without app calls", () => {
    for (const name of ["unrelated", "agent_native_app_call"]) {
      const projected = entries(name);
      const work = projected[0];
      if (work?.kind !== "work") throw new Error("Expected tool entry");
      Object.defineProperty(work.entry, "toolData", {
        get: () => {
          throw new Error("Read output");
        },
      });
      const key = approvalRefreshKey(projected);
      Object.defineProperty(projected, 0, {
        get: () => {
          throw new Error("Rescanned timeline");
        },
      });
      expect(approvalRefreshKey(projected)).toBe(key);
    }
    expect(approvalRefreshKey(entries("unrelated"))).toBe("[]");
    expect(approvalRefreshKey([])).toBe("[]");
  });
});
