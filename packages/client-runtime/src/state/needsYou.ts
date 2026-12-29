import type { AppActionApprovalSummary } from "@t3tools/contracts/agentNativeApps";
import type { ProjectId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";

import { visibleAppActionApprovals } from "../appActionApproval.ts";
import { threadKey } from "./entities.ts";
import type { EnvironmentThreadShell } from "./models.ts";
import type { PendingThreadRequests } from "./threadRequests.ts";

export type NeedsYouKind = "approval" | "question";

/** One chat waiting on the user for one kind of request. */
export interface NeedsYouRow {
  /** Stable while the chat keeps waiting on this kind, so a row survives its head request changing. */
  readonly key: string;
  readonly thread: ScopedThreadRef;
  readonly projectId: ProjectId;
  readonly title: string;
  readonly kind: NeedsYouKind;
  /** What the chat opens to: its oldest open request of this kind. Null until the chat loads. */
  readonly summary: string | null;
  /** Open requests of this kind in the chat; the others follow the head once it is answered. */
  readonly count: number;
  /** When the chat started waiting, for oldest-first ordering. */
  readonly since: string;
}

export type NeedsYouShell = {
  /** App calls awaiting approval count as approvals but are not among the chat's runtime requests. */
  readonly source?: {
    readonly pendingAppActionApprovals?: ReadonlyArray<AppActionApprovalSummary> | undefined;
  };
} & Pick<
  EnvironmentThreadShell,
  | "environmentId"
  | "id"
  | "projectId"
  | "title"
  | "archivedAt"
  | "deletedAt"
  | "updatedAt"
  | "hasPendingApprovals"
  | "hasPendingUserInput"
  | "pendingUserInputAt"
>;

export function needsYouRowKey(thread: ScopedThreadRef, kind: NeedsYouKind): string {
  return `${threadKey(thread)}\u0000${kind}`;
}

/**
 * Oldest first, one row per chat and kind. The shell's flags say a chat is waiting before it
 * loads; once loaded, its requests must agree, so an answer on any client removes the row.
 * Only the head request of each kind gets a row: the chat opens to that one.
 */
export function deriveNeedsYouRows(
  shells: ReadonlyArray<NeedsYouShell>,
  readPending: (thread: ScopedThreadRef) => PendingThreadRequests | null,
  include: (shell: NeedsYouShell) => boolean = () => true,
): ReadonlyArray<NeedsYouRow> {
  const rows: NeedsYouRow[] = [];
  for (const shell of shells) {
    if (shell.archivedAt !== null || shell.deletedAt !== null) continue;
    if (!shell.hasPendingApprovals && !shell.hasPendingUserInput) continue;
    if (!include(shell)) continue;
    const thread = { environmentId: shell.environmentId, threadId: shell.id };
    const pending = readPending(thread);
    const base = { thread, projectId: shell.projectId, title: shell.title };
    if (shell.hasPendingUserInput && (pending === null || pending.userInputs.length > 0)) {
      const head = pending?.userInputs[0];
      rows.push({
        ...base,
        key: needsYouRowKey(thread, "question"),
        kind: "question",
        summary: head?.questions[0]?.question ?? null,
        count: pending?.userInputs.length ?? 1,
        since: head?.createdAt ?? shell.pendingUserInputAt ?? shell.updatedAt,
      });
    }
    const appCalls = visibleAppActionApprovals(shell.source?.pendingAppActionApprovals);
    const approvalCount = (pending?.approvals.length ?? 0) + appCalls.length;
    if (shell.hasPendingApprovals && (pending === null || approvalCount > 0)) {
      const head = pending?.approvals[0];
      rows.push({
        ...base,
        key: needsYouRowKey(thread, "approval"),
        kind: "approval",
        summary: head?.detail ?? head?.reason ?? appCalls[0]?.headline ?? null,
        count: Math.max(approvalCount, 1),
        since: head?.createdAt ?? shell.updatedAt,
      });
    }
  }
  // Hermes has no toSorted.
  return rows
    .slice()
    .sort(
      (left, right) => left.since.localeCompare(right.since) || left.key.localeCompare(right.key),
    );
}

/** Keeps the previous list's identity while nothing a row shows has changed. */
export function sameNeedsYouRows(
  left: ReadonlyArray<NeedsYouRow>,
  right: ReadonlyArray<NeedsYouRow>,
): boolean {
  return (
    left.length === right.length &&
    left.every((row, index) => {
      const other = right[index]!;
      return (
        row.key === other.key &&
        row.title === other.title &&
        row.summary === other.summary &&
        row.count === other.count &&
        row.projectId === other.projectId
      );
    })
  );
}
