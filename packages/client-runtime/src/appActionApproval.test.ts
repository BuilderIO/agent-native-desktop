import { describe, expect, it, vi } from "vite-plus/test";
import {
  appCallRefreshKey,
  createApprovalRefreshKey as createSharedApprovalRefreshKey,
  approvalEntryFromProjectedItem,
  type ApprovalRefreshEntry as TimelineEntry,
} from "./appActionApproval.ts";

const createApprovalRefreshKey = (predicate?: (entry: TimelineEntry) => string | null) =>
  createSharedApprovalRefreshKey((entry: TimelineEntry) => entry, predicate);

const entries = (
  toolName: string | null,
  title: string | null = null,
  status = "completed",
): TimelineEntry[] => [
  {
    id: "tool",
    entry: {
      itemType: "dynamic_tool",
      projectedItem: {
        sourceThreadId: "thread",
        sourceItemId: "tool",
        item: { type: "dynamic_tool", toolName, title, status, updatedAt: "2026-01-01" },
      },
    },
  },
];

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
    if (work?.entry === undefined) throw new Error("Expected projected work entry");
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
      entry.entry ? appCallRefreshKey(entry.entry) : null,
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
      entry.entry ? appCallRefreshKey(entry.entry) : null,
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

describe("projected approval entries", () => {
  it("tracks calls before feed grouping and keeps inherited source identities distinct", () => {
    const work = entries("agent_native_app_call", null, "running")[0]!.entry!;
    const row = work.projectedItem!;
    const keyForRows = createSharedApprovalRefreshKey(approvalEntryFromProjectedItem);
    const first = keyForRows([row]);
    expect(first).not.toBe("[]");
    expect(keyForRows([{ ...row, item: { ...row.item, status: "waiting" } }])).not.toBe(first);
    expect(keyForRows([row, { ...row, sourceThreadId: "other" }])).not.toBe(first);
    expect(approvalEntryFromProjectedItem(row).id).not.toBe(
      approvalEntryFromProjectedItem({ ...row, sourceThreadId: "other" }).id,
    );
    expect(
      keyForRows([{ ...row, item: { type: "message", title: "agent_native_app_call" } }]),
    ).toBe("[]");
  });
});
