// A failed build or apply is never a dead end. It becomes a structured brief for the same chat.
export type SourceFailure = {
  app: string;
  workspace: string;
  goal?: string | undefined;
  editDigest: string;
  error: string;
};

const attempts = new Map<string, { digest: string; error: string; count: number }>();
const lastGood = new Map<string, string>();
const key = (app: string, workspace: string) => `${app}\n${workspace}`;

export function noteSourceSuccess(app: string, workspace: string, changeId: string) {
  lastGood.set(key(app, workspace), changeId);
  attempts.delete(key(app, workspace));
}

function lastGoodChange(app: string, workspace: string) {
  return lastGood.get(key(app, workspace));
}

// Scope the error to one short line: no stack traces, absolute paths or secrets reach the chat.
export function scopeError(error: unknown, workspace: string) {
  const text = error instanceof Error ? error.message : String(error ?? "");
  const line = text.split("\n").find((entry) => entry.trim()) ?? "The change was not applied.";
  return line
    .split(workspace)
    .join(".")
    .replace(/\/Users\/[^\s/]+/g, "~")
    .slice(0, 300);
}

export function sourceRecoveryBrief(failure: SourceFailure, currentDigest: string | null) {
  const k = key(failure.app, failure.workspace);
  const prev = attempts.get(k);
  const same = prev?.digest === failure.editDigest && prev.error === failure.error;
  const count = (prev?.count ?? 0) + 1;
  attempts.set(k, { digest: failure.editDigest, error: failure.error, count });
  // The user or agent kept editing after the failure: the failed edit is no longer the checkout.
  const changed = currentDigest !== null && currentDigest !== failure.editDigest;
  const action = changed
    ? "The checkout changed after this failure. Re-read the current edits before touching anything, then retry once."
    : same && count > 1
      ? "This exact failure repeated. Do not retry unchanged. Find the root cause in the scoped error, or revert to the last good version and tell the user what blocked the change."
      : "Diagnose the scoped error, repair only the files involved, retry once, and verify the live result.";
  const good = lastGoodChange(failure.app, failure.workspace);
  return {
    attempt: count,
    repeated: same && count > 1,
    changed,
    text: [
      "The build of your last source edit failed. Recover in this chat; do not ask the user to debug.",
      `App: ${failure.app}`,
      `Goal: ${failure.goal ?? "the user's last request in this chat"}`,
      `Workspace: ${failure.workspace}`,
      `Edit: ${failure.editDigest.slice(0, 12)} (attempt ${count})`,
      `Last good version: ${good ?? "none saved in this session"}`,
      `Error: ${failure.error}`,
      `Recovery: ${action}`,
    ].join("\n"),
  };
}

/** Keep any unsent text the user already typed; add the brief after it once. */
export function withRecoveryBrief(draft: string, brief: string) {
  if (draft.includes(brief)) return draft;
  return draft.trim() ? `${draft.trimEnd()}\n\n${brief}` : brief;
}

// A background action can report only the scoped check. Never send paths, patches or build output.
export function recoveryReceipt(status: "ok" | "declined" | "failed", message: string) {
  return { status, message };
}
