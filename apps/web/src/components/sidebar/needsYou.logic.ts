import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import type { PendingThreadRequests } from "@t3tools/client-runtime/state/thread-requests";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { splitApprovalSummaryDetail } from "@t3tools/shared/appActionApproval";

export interface NeedsYouRequest {
  readonly key: string;
  readonly thread: ScopedThreadRef;
  readonly title: string;
  readonly projectKey: string;
  readonly kind: "question" | "approval";
  readonly summary: string | null;
  readonly projectCommand?: boolean;
  readonly createdAt: string;
}

export function needsYouRequestKey(thread: ScopedThreadRef, requestId: string): string {
  return `${scopedThreadKey(thread)}:${requestId}`;
}

/** One entry per open question and per open approval, oldest first, across every live chat. */
export function deriveNeedsYouRequests(
  shells: ReadonlyArray<EnvironmentThreadShell>,
  readPending: (thread: ScopedThreadRef) => PendingThreadRequests | null,
): ReadonlyArray<NeedsYouRequest> {
  const requests: NeedsYouRequest[] = [];
  for (const shell of shells) {
    if (shell.archivedAt !== null || shell.deletedAt !== null) continue;
    if (!shell.hasPendingApprovals && !shell.hasPendingUserInput) continue;
    const thread = { environmentId: shell.environmentId, threadId: shell.id };
    const pending = readPending(thread);
    if (!pending) continue;
    const base = {
      thread,
      title: shell.title,
      projectKey: `${shell.environmentId}:${shell.projectId}`,
    };
    for (const input of pending.userInputs) {
      requests.push({
        ...base,
        key: needsYouRequestKey(thread, input.requestId),
        kind: "question",
        summary: input.questions[0]?.question ?? null,
        createdAt: input.createdAt,
      });
    }
    for (const approval of pending.approvals) {
      const summary =
        splitApprovalSummaryDetail(approval.detail)?.summary ??
        approval.detail ??
        approval.reason ??
        null;
      requests.push({
        ...base,
        key: needsYouRequestKey(thread, approval.requestId),
        kind: "approval",
        projectCommand: approval.requestKind === "command" && !shell.worktreePath,
        summary,
        createdAt: approval.createdAt,
      });
    }
  }
  return requests.toSorted(
    (left, right) =>
      left.createdAt.localeCompare(right.createdAt) || left.key.localeCompare(right.key),
  );
}

export function sameNeedsYouRequests(
  left: ReadonlyArray<NeedsYouRequest>,
  right: ReadonlyArray<NeedsYouRequest>,
): boolean {
  return (
    left.length === right.length &&
    left.every((entry, index) => {
      const other = right[index]!;
      return (
        entry.key === other.key &&
        entry.title === other.title &&
        entry.summary === other.summary &&
        entry.projectCommand === other.projectCommand &&
        entry.projectKey === other.projectKey
      );
    })
  );
}

/** Dismissal is per request, so a later request on the same chat is shown again. */
export function partitionNeedsYou(
  requests: ReadonlyArray<NeedsYouRequest>,
  dismissed: ReadonlyArray<string>,
): {
  readonly visible: ReadonlyArray<NeedsYouRequest>;
  readonly hidden: ReadonlyArray<NeedsYouRequest>;
} {
  const dismissedKeys = new Set(dismissed);
  return {
    visible: requests.filter((request) => !dismissedKeys.has(request.key)),
    hidden: requests.filter((request) => dismissedKeys.has(request.key)),
  };
}

const MAX_DISMISSED_KEYS = 500;

export function addDismissedKeys(
  dismissed: ReadonlyArray<string>,
  keys: ReadonlyArray<string>,
): ReadonlyArray<string> {
  return [...dismissed.filter((key) => !keys.includes(key)), ...keys].slice(-MAX_DISMISSED_KEYS);
}

export function removeDismissedKeys(
  dismissed: ReadonlyArray<string>,
  keys: ReadonlyArray<string>,
): ReadonlyArray<string> {
  return dismissed.filter((key) => !keys.includes(key));
}
