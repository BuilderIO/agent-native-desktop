import { describe, expect, it, vi } from "vite-plus/test";
import { AppActionApprovalError, type OrchestrationV2TurnItem } from "@t3tools/contracts";
import { deriveTimelineEntriesFromVisibleTurnItems, type TimelineEntry } from "../../session-logic";
import { makeStreamingTimelineFixture } from "../../test-fixtures";
import { appReviewClearer } from "./appReviewClearer";
import * as Cause from "effect/Cause";
import { AsyncResult } from "effect/reactivity";
import type { WorkspaceAppApprovalOutcome } from "@agent-native/shell";
import { createApprovalRefreshCursor } from "./toolApprovalRequest";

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
    const approvalRefreshKey = (rows: ReadonlyArray<TimelineEntry>) =>
      createApprovalRefreshCursor()("thread", rows);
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
    const cursor = createApprovalRefreshCursor();
    const approvalRefreshKey = (rows: ReadonlyArray<TimelineEntry>) => cursor("thread", rows);
    const running = entries("agent_native_app_call", null, "running");
    const waiting = entries("agent_native_app_call", null, "waiting");
    const completed = entries("agent_native_app_call");
    expect(approvalRefreshKey(running)).not.toBe(approvalRefreshKey(waiting));
    expect(approvalRefreshKey(completed)).not.toBe(approvalRefreshKey(waiting));
    expect(
      approvalRefreshKey([
        ...completed,
        ...entries("unrelated").map((row) => ({ ...row, id: "unrelated" })),
      ]),
    ).toBe(approvalRefreshKey(completed));
    expect(
      approvalRefreshKey([...completed, ...completed.map((row) => ({ ...row, id: "second" }))]),
    ).not.toBe(approvalRefreshKey(completed));
  });

  it("scans only the tail on ordinary immutable updates and resets for replacement histories", () => {
    const predicate = vi.fn((entry: TimelineEntry) =>
      entry.kind === "work" && entry.entry.toolTitle === "agent_native_app_call" ? entry.id : null,
    );
    const cursor = createApprovalRefreshCursor(predicate);
    const template = entries("unrelated")[0]!;
    const rows = Array.from({ length: 1000 }, (_, index) => ({ ...template, id: String(index) }));
    expect(cursor("thread", rows)).toBe("[]");
    expect(predicate).toHaveBeenCalledTimes(1000);
    predicate.mockClear();
    expect(cursor("thread", [...rows.slice(0, -1), { ...rows[999]!, createdAt: "changed" }])).toBe(
      "[]",
    );
    expect(predicate.mock.calls.length).toBeLessThanOrEqual(31);
    for (const [thread, replacement] of [
      ["other", rows],
      ["other", rows.slice(0, 500)],
      ["other", [{ ...rows[0]!, id: "replacement" }, ...rows.slice(1, 500)]],
    ] as const) {
      predicate.mockClear();
      cursor(thread, replacement);
      expect(predicate).toHaveBeenCalledTimes(replacement.length);
    }
  });
});

describe("pre-cleared app reviews", () => {
  it("shares in-flight and completed clears across consumers and remounts by record id", async () => {
    const owner = {};
    let resolve!: (outcome: WorkspaceAppApprovalOutcome) => void;
    const pending = new Promise<WorkspaceAppApprovalOutcome>((done) => {
      resolve = done;
    });
    const clear = vi.fn(() => pending);
    const report = vi.fn(async () => AsyncResult.success(undefined));
    const first = appReviewClearer(owner)("env:thread:id", 10000, clear, report, 0);
    const second = appReviewClearer(owner)("env:thread:id", 10000, clear, report, 0);
    expect(second).toBe(first);
    resolve("approved");
    expect(await first).toBe("approved");
    expect(await appReviewClearer(owner)("env:thread:id", 10000, clear, report, 0)).toBe(
      "approved",
    );
    expect(clear).toHaveBeenCalledTimes(1);
    expect(report).toHaveBeenCalledExactlyOnceWith("approved");
    await appReviewClearer(owner)("env:thread:other", 10000, clear, report, 0);
    await appReviewClearer({})("env:thread:id", 10000, clear, report, 0);
    expect(clear).toHaveBeenCalledTimes(3);
    await appReviewClearer(owner)("env:thread:id", 20000, clear, report, 10000);
    expect(clear).toHaveBeenCalledTimes(4);
  });

  it.each(["approved", "already_decided", "expired"] as const)(
    "accepts not_found only after a successful app clear (%s)",
    async (outcome) => {
      const error = new AppActionApprovalError({ reason: "not_found" });
      const result = appReviewClearer({})(
        "id",
        10000,
        async () => outcome,
        async () => AsyncResult.failure(Cause.fail(error)),
        0,
      );
      if (outcome === "expired") await expect(result).rejects.toBe(error);
      else expect(await result).toBe(outcome);
    },
  );

  it("preserves genuine decision failures and allows another attempt if the app was unavailable", async () => {
    const owner = {};
    const clear = vi
      .fn<() => Promise<WorkspaceAppApprovalOutcome>>()
      .mockResolvedValueOnce("unavailable")
      .mockResolvedValue("approved");
    const error = new AppActionApprovalError({ reason: "call_mismatch" });
    const report = vi.fn(async () => AsyncResult.failure(Cause.fail(error)));
    expect(await appReviewClearer(owner)("id", 10000, clear, report, 0)).toBe("unavailable");
    expect(report).not.toHaveBeenCalled();
    await expect(appReviewClearer(owner)("id", 10000, clear, report, 0)).rejects.toBe(error);
    await expect(appReviewClearer(owner)("id", 10000, clear, report, 0)).rejects.toBe(error);
    expect(clear).toHaveBeenCalledTimes(2);
    expect(report).toHaveBeenCalledTimes(1);
  });
});
