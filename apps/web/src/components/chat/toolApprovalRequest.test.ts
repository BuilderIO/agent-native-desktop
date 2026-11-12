import { describe, expect, it, vi } from "vite-plus/test";
import { AppActionApprovalError, type OrchestrationV2TurnItem } from "@t3tools/contracts";
import { deriveTimelineEntriesFromVisibleTurnItems, type TimelineEntry } from "../../session-logic";
import { makeStreamingTimelineFixture } from "../../test-fixtures";
import { appReviewClearer } from "./appReviewClearer";
import * as Cause from "effect/Cause";
import { AsyncResult } from "effect/reactivity";
import type { WorkspaceAppApprovalOutcome } from "@agent-native/shell";
import { appCallRefreshKey, createApprovalRefreshKey } from "./toolApprovalRequest";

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
      createApprovalRefreshKey()(rows);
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
    const cursor = createApprovalRefreshKey();
    const approvalRefreshKey = (rows: ReadonlyArray<TimelineEntry>) => cursor(rows);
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

  it("visits at most 30 entries and does no scan for an unchanged tail", () => {
    const predicate = vi.fn((entry: TimelineEntry) => (entry.id === "new" ? entry.id : null));
    const keyForTail = createApprovalRefreshKey(predicate);
    const template = entries("unrelated")[0]!;
    const rows = Array.from({ length: 1000 }, (_, index) => ({ ...template, id: String(index) }));
    const key = keyForTail(rows);
    expect(predicate).toHaveBeenCalledTimes(30);
    predicate.mockClear();
    expect(keyForTail([...rows])).toBe(key);
    expect(predicate).not.toHaveBeenCalled();
    expect(keyForTail([{ ...rows[0]!, id: "old-change" }, ...rows.slice(1)])).toBe(key);
    expect(predicate).not.toHaveBeenCalled();
    expect(keyForTail([...rows, { ...template, id: "new" }])).not.toBe(key);
    expect(predicate).toHaveBeenCalledTimes(30);
    expect(keyForTail([])).toBe("[]");
    expect(keyForTail([template])).not.toContain("new");
  });

  it("ignores calls outside the tail and forgets removed entries", () => {
    const keyForTail = createApprovalRefreshKey();
    const call = entries("agent_native_app_call")[0]!;
    const ordinary = entries("unrelated")[0]!;
    const tail = Array.from({ length: 30 }, (_, index) => ({ ...ordinary, id: String(index) }));
    expect(keyForTail([call, ...tail])).toBe("[]");
    expect(keyForTail([...tail, call])).not.toBe("[]");
    expect(keyForTail(tail)).toBe("[]");
    expect(keyForTail([])).toBe("[]");
  });

  it("rechecks changed tail rows when the timeline update marker changes", () => {
    const keyForTail = createApprovalRefreshKey();
    const ordinary = entries("unrelated")[0]!;
    const running = entries("agent_native_app_call", null, "running")[0]!;
    const completed = entries("agent_native_app_call")[0]!;
    const first = keyForTail([running, ordinary], "first");
    expect(keyForTail([completed, ordinary], "second")).not.toBe(first);
    expect(keyForTail([{ ...ordinary, id: "replacement" }, ordinary], "third")).toBe("[]");
  });

  it("refreshes a remembered call that completes outside the tail, then forgets it", () => {
    const predicate = vi.fn((entry: TimelineEntry) =>
      entry.kind === "work" ? appCallRefreshKey(entry.entry) : null,
    );
    const keyForTail = createApprovalRefreshKey(predicate);
    const running = entries("agent_native_app_call", null, "running")[0]!;
    const completed = entries("agent_native_app_call")[0]!;
    const ordinary = entries("unrelated")[0]!;
    const tail = Array.from({ length: 30 }, (_, index) => ({ ...ordinary, id: String(index) }));
    keyForTail([running], "first");
    const rows = [running, ...tail];
    const key = keyForTail(rows, "second");
    predicate.mockClear();
    expect(keyForTail(rows, "second")).toBe(key);
    expect(predicate).not.toHaveBeenCalled();
    expect(keyForTail([completed, ...tail], "second")).not.toBe(key);
    predicate.mockClear();
    expect(keyForTail([completed, ...tail], "fourth")).toBe("[]");
    expect(predicate).toHaveBeenCalledTimes(30);
  });

  it("remembers at most 20 in-flight calls and drops moved or removed calls", () => {
    const predicate = vi.fn((entry: TimelineEntry) =>
      entry.kind === "work" ? appCallRefreshKey(entry.entry) : null,
    );
    const keyForTail = createApprovalRefreshKey(predicate);
    const running = entries("agent_native_app_call", null, "running")[0]!;
    const ordinary = entries("unrelated")[0]!;
    const calls = Array.from({ length: 30 }, (_, index) => ({ ...running, id: `call-${index}` }));
    const tail = Array.from({ length: 30 }, (_, index) => ({ ...ordinary, id: String(index) }));
    keyForTail(calls);
    predicate.mockClear();
    const rows = [...calls, ...tail];
    const key = keyForTail(rows);
    expect(predicate).toHaveBeenCalledTimes(50);
    expect(JSON.parse(key)).toHaveLength(20);
    predicate.mockClear();
    expect(keyForTail(rows)).toBe(key);
    expect(predicate).not.toHaveBeenCalled();
    expect(keyForTail([ordinary, ...calls, ...tail])).toBe("[]");
    expect(keyForTail([...calls, ...tail])).toBe("[]");
    expect(keyForTail(tail)).toBe("[]");
    expect(createApprovalRefreshKey()(rows)).toBe("[]");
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
    expect(appReviewClearer(owner)("env:thread:id", 20000, clear, report, 10000)).toBe(first);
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

  it("keeps unavailable clears for manual fallback across refetches", async () => {
    const clearer = appReviewClearer({});
    const clear = vi.fn(async () => "unavailable" as const);
    const report = vi.fn(async () => AsyncResult.success(undefined));
    expect(await clearer("id", 10000, clear, report, 0)).toBe("unavailable");
    expect(await clearer("id", 10000, clear, report, 0, {})).toBe("unavailable");
    expect(clear).toHaveBeenCalledTimes(1);
    expect(report).not.toHaveBeenCalled();
    expect(clearer.needsDecision("id", 0)).toBe(true);
  });

  it("retains a rejected clear for manual fallback", async () => {
    const clearer = appReviewClearer({});
    const error = new Error("Could not reach the app.");
    const clear = vi.fn(async () => {
      throw error;
    });
    const report = vi.fn(async () => AsyncResult.success(undefined));
    for (let attempt = 0; attempt < 5; attempt++) {
      const result = clearer("id", 10000, clear, report, 0);
      expect(clearer("id", 10000, clear, report, 0)).toBe(result);
      await expect(result).rejects.toBe(error);
    }
    expect(clear).toHaveBeenCalledTimes(1);
    expect(report).not.toHaveBeenCalled();
    expect(clearer.needsDecision("id", 0)).toBe(true);
    expect(clearer.failure("id", 0)).toBe(error);
  });

  it("retries only a successful clear's rejected report", async () => {
    const clearer = appReviewClearer({});
    const clear = vi.fn(async () => "approved" as const);
    const report = vi
      .fn()
      .mockRejectedValueOnce(new Error("Disconnected"))
      .mockResolvedValue(AsyncResult.success(undefined));
    await expect(clearer("id", 10000, clear, report, 0)).rejects.toThrow("Disconnected");
    expect(clearer.needsDecision("id", 0)).toBe(true);
    await expect(clearer("id", 10000, clear, report, 0)).rejects.toThrow("Disconnected");
    expect(report).toHaveBeenCalledTimes(1);
    expect(await clearer("id", 10000, clear, report, 0, {})).toBe("approved");
    expect(clear).toHaveBeenCalledTimes(1);
    expect(report).toHaveBeenCalledTimes(2);
  });
});
