import {
  EnvironmentId,
  ProjectId,
  RuntimeRequestId,
  ThreadId,
} from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { describe, expect, it } from "vite-plus/test";

import { threadKey } from "./entities.ts";
import {
  deriveNeedsYouRows,
  needsYouRowKey,
  sameNeedsYouRows,
  type NeedsYouShell,
} from "./needsYou.ts";
import type { PendingThreadRequests } from "./threadRequests.ts";

const desk = EnvironmentId.make("desk");
const laptop = EnvironmentId.make("laptop");

function shell(
  environmentId: EnvironmentId,
  id: string,
  overrides: Partial<NeedsYouShell> = {},
): NeedsYouShell {
  return {
    environmentId,
    id: ThreadId.make(id),
    projectId: ProjectId.make("project"),
    title: `Chat ${id}`,
    archivedAt: null,
    deletedAt: null,
    updatedAt: "2026-12-14T10:00:00.000Z",
    hasPendingApprovals: false,
    hasPendingUserInput: false,
    pendingUserInputAt: null,
    ...overrides,
  };
}

function approval(id: string, createdAt: string, detail?: string) {
  return {
    requestId: RuntimeRequestId.make(id),
    requestKind: "command" as const,
    createdAt,
    ...(detail === undefined ? {} : { detail }),
    responseCapability: "live" as const,
  };
}

function question(id: string, createdAt: string, text: string) {
  return {
    requestId: RuntimeRequestId.make(id),
    createdAt,
    questions: [{ id: "q", header: "Q", question: text, options: [], multiSelect: false }],
    responseCapability: "live" as const,
    dismissible: false,
  } as unknown as PendingThreadRequests["userInputs"][number];
}

function reader(pending: Record<string, PendingThreadRequests | null>) {
  return (thread: ScopedThreadRef) => pending[threadKey(thread)] ?? null;
}

const key = (environmentId: EnvironmentId, id: string) =>
  threadKey({ environmentId, threadId: ThreadId.make(id) });

describe("deriveNeedsYouRows", () => {
  it("lists waiting chats from every environment, oldest first", () => {
    const rows = deriveNeedsYouRows(
      [
        shell(laptop, "b", { hasPendingApprovals: true }),
        shell(desk, "a", { hasPendingUserInput: true }),
        shell(desk, "idle"),
      ],
      reader({
        [key(laptop, "b")]: {
          approvals: [approval("r1", "2026-12-14T09:00:00.000Z", "Run tests")],
          userInputs: [],
        },
        [key(desk, "a")]: {
          approvals: [],
          userInputs: [question("r2", "2026-12-14T08:00:00.000Z", "Which branch?")],
        },
      }),
    );
    expect(rows.map((row) => [row.thread.environmentId, row.thread.threadId, row.kind])).toEqual([
      ["desk", "a", "question"],
      ["laptop", "b", "approval"],
    ]);
    expect(rows.map((row) => row.summary)).toEqual(["Which branch?", "Run tests"]);
  });

  it("skips archived and deleted chats and anything the caller excludes", () => {
    const rows = deriveNeedsYouRows(
      [
        shell(desk, "archived", { hasPendingApprovals: true, archivedAt: "2026-12-01T00:00:00Z" }),
        shell(desk, "deleted", { hasPendingApprovals: true, deletedAt: "2026-12-01T00:00:00Z" }),
        shell(desk, "agent", { hasPendingApprovals: true }),
        shell(desk, "kept", { hasPendingApprovals: true }),
      ],
      () => null,
      (candidate) => candidate.id !== ThreadId.make("agent"),
    );
    expect(rows.map((row) => row.thread.threadId)).toEqual(["kept"]);
  });

  it("lists a flagged chat before it loads, then adds what it is asking", () => {
    const flagged = [shell(desk, "a", { hasPendingApprovals: true })];
    expect(deriveNeedsYouRows(flagged, () => null)).toMatchObject([
      { kind: "approval", summary: null, count: 1, since: "2026-12-14T10:00:00.000Z" },
    ]);
    const loaded = deriveNeedsYouRows(
      flagged,
      reader({
        [key(desk, "a")]: {
          approvals: [approval("r1", "2026-12-14T09:00:00.000Z", "Delete build/")],
          userInputs: [],
        },
      }),
    );
    expect(loaded[0]).toMatchObject({ summary: "Delete build/", count: 1 });
    expect(loaded[0]?.key).toBe(deriveNeedsYouRows(flagged, () => null)[0]?.key);
  });

  it("drops a row once the loaded chat shows the request answered, even if the shell lags", () => {
    const rows = deriveNeedsYouRows(
      [shell(desk, "a", { hasPendingApprovals: true, hasPendingUserInput: true })],
      reader({
        [key(desk, "a")]: {
          approvals: [],
          userInputs: [question("r2", "2026-12-14T08:00:00.000Z", "Which branch?")],
        },
      }),
    );
    expect(rows.map((row) => row.kind)).toEqual(["question"]);
  });

  it("answering one request leaves the chat's other work and other chats untouched", () => {
    const shells = [
      shell(desk, "a", { hasPendingApprovals: true, hasPendingUserInput: true }),
      shell(laptop, "b", { hasPendingApprovals: true }),
    ];
    const before = deriveNeedsYouRows(
      shells,
      reader({
        [key(desk, "a")]: {
          approvals: [
            approval("r1", "2026-12-14T07:00:00.000Z", "first"),
            approval("r3", "2026-12-14T07:30:00.000Z", "second"),
          ],
          userInputs: [question("r2", "2026-12-14T08:00:00.000Z", "Which branch?")],
        },
        [key(laptop, "b")]: {
          approvals: [approval("r4", "2026-12-14T09:00:00.000Z", "Run tests")],
          userInputs: [],
        },
      }),
    );
    expect(
      before.find((row) => row.kind === "approval" && row.thread.threadId === "a"),
    ).toMatchObject({ summary: "first", count: 2 });
    const after = deriveNeedsYouRows(
      shells,
      reader({
        [key(desk, "a")]: {
          approvals: [approval("r3", "2026-12-14T07:30:00.000Z", "second")],
          userInputs: [question("r2", "2026-12-14T08:00:00.000Z", "Which branch?")],
        },
        [key(laptop, "b")]: {
          approvals: [approval("r4", "2026-12-14T09:00:00.000Z", "Run tests")],
          userInputs: [],
        },
      }),
    );
    expect(after.map((row) => row.key)).toEqual(before.map((row) => row.key));
    expect(
      after.find((row) => row.kind === "approval" && row.thread.threadId === "a"),
    ).toMatchObject({ summary: "second", count: 1 });
    expect(after.filter((row) => row.kind === "question")).toEqual(
      before.filter((row) => row.kind === "question"),
    );
    expect(after.filter((row) => row.thread.environmentId === "laptop")).toEqual(
      before.filter((row) => row.thread.environmentId === "laptop"),
    );
  });

  it("keeps a chat that waits only on an app call, which has no runtime request", () => {
    const waiting = shell(desk, "a", {
      hasPendingApprovals: true,
      source: { pendingAppActionApprovals: [{ id: "call-1", headline: "Send the invoice" }] },
    });
    const loaded = { approvals: [], userInputs: [] };
    expect(deriveNeedsYouRows([waiting], () => loaded)).toMatchObject([
      { kind: "approval", summary: "Send the invoice", count: 1 },
    ]);
    const cleared = shell(desk, "a", {
      hasPendingApprovals: true,
      source: {
        pendingAppActionApprovals: [
          { id: "call-1", headline: "Send the invoice", preCleared: true },
        ],
      },
    });
    expect(deriveNeedsYouRows([cleared], () => loaded)).toEqual([]);
  });

  it("gives one chat a row per kind, keyed apart", () => {
    const thread = { environmentId: desk, threadId: ThreadId.make("a") };
    expect(needsYouRowKey(thread, "approval")).not.toBe(needsYouRowKey(thread, "question"));
  });
});

describe("sameNeedsYouRows", () => {
  const shells = [shell(desk, "a", { hasPendingApprovals: true })];
  const rowsFor = (detail: string) =>
    deriveNeedsYouRows(
      shells,
      reader({
        [key(desk, "a")]: {
          approvals: [approval("r1", "2026-12-14T09:00:00.000Z", detail)],
          userInputs: [],
        },
      }),
    );

  it("treats rebuilt but identical rows as the same", () => {
    expect(sameNeedsYouRows(rowsFor("Run tests"), rowsFor("Run tests"))).toBe(true);
  });

  it("notices a changed summary", () => {
    expect(sameNeedsYouRows(rowsFor("Run tests"), rowsFor("Run lint"))).toBe(false);
  });
});
