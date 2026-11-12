import type { WorkspaceAppApprovalOutcome } from "@agent-native/shell";
import { AppActionApprovalError } from "@t3tools/contracts";
import type { AtomCommandResult } from "@t3tools/client-runtime/state/runtime";
import * as Cause from "effect/Cause";
import * as Schema from "effect/Schema";

const isAppActionApprovalError = Schema.is(AppActionApprovalError);

const makeClearer = () => {
  const records = new Map<
    string,
    { expiresAt: number; result: Promise<WorkspaceAppApprovalOutcome> }
  >();
  return (
    key: string,
    expiresAt: number,
    clear: () => Promise<WorkspaceAppApprovalOutcome>,
    report: (
      outcome: Exclude<WorkspaceAppApprovalOutcome, "unavailable">,
    ) => Promise<AtomCommandResult<unknown, unknown>>,
    now = Date.now(),
  ) => {
    for (const [id, record] of records) if (record.expiresAt <= now) records.delete(id);
    const previous = records.get(key);
    if (previous) return previous.result;
    const result = Promise.resolve().then(async () => {
      const outcome = await clear();
      if (outcome === "unavailable") {
        records.delete(key);
        return outcome;
      }
      const decision = await report(outcome);
      if (decision._tag === "Failure") {
        const error = Cause.squash(decision.cause);
        if (
          !(
            isAppActionApprovalError(error) &&
            error.reason === "not_found" &&
            (outcome === "approved" || outcome === "already_decided")
          )
        )
          throw error;
      }
      return outcome;
    });
    records.set(key, { expiresAt, result });
    return result;
  };
};

const clearers = new WeakMap<object, ReturnType<typeof makeClearer>>();

export const appReviewClearer = (owner: object) => {
  let clearer = clearers.get(owner);
  if (!clearer) {
    clearer = makeClearer();
    clearers.set(owner, clearer);
  }
  return clearer;
};
