import type { AppActionApprovalDecisionInput } from "@t3tools/contracts";
import { AppActionApprovalError } from "@t3tools/contracts";
import type { AtomCommandResult } from "./runtime.ts";
import * as Cause from "effect/Cause";
import * as Schema from "effect/Schema";

type WorkspaceAppApprovalOutcome = NonNullable<AppActionApprovalDecisionInput["reviewOutcome"]>;

const isAppActionApprovalError = Schema.is(AppActionApprovalError);
const MAX_RECORDS = 1000;

const makeClearer = (currentTime: () => number) => {
  const records = new Map<
    string,
    {
      expiresAt: number;
      revision: object | undefined;
      reportRetried: boolean;
      outcome?: Exclude<WorkspaceAppApprovalOutcome, "unavailable">;
      result?: Promise<WorkspaceAppApprovalOutcome> | undefined;
      failed: boolean;
      completed: boolean;
      failure?: unknown;
    }
  >();
  const prune = (now = currentTime()) => {
    for (const [id, record] of records)
      if (record.expiresAt <= now && (record.completed || record.failed)) records.delete(id);
  };
  const run = (
    key: string,
    expiresAt: number,
    clear: () => Promise<WorkspaceAppApprovalOutcome>,
    report: (
      outcome: Exclude<WorkspaceAppApprovalOutcome, "unavailable">,
    ) => Promise<AtomCommandResult<unknown, unknown>>,
    now = currentTime(),
    revision?: object,
    refresh?: () => void,
  ) => {
    prune(now);
    const previous = records.get(key);
    if (
      previous?.result &&
      !(
        previous.failed &&
        previous.outcome &&
        !previous.reportRetried &&
        revision !== previous.revision
      )
    )
      return previous.result;
    // Overflow falls back to a manual decision without evicting live guards.
    if (!previous && records.size >= MAX_RECORDS)
      return Promise.resolve<WorkspaceAppApprovalOutcome>("unavailable");
    const record = previous ?? {
      expiresAt,
      revision,
      reportRetried: false,
      failed: false,
      completed: false,
    };
    if (previous) record.reportRetried = true;
    record.revision = revision;
    const result = Promise.resolve()
      .then(async () => {
        const outcome = record.outcome ?? (await clear());
        if (outcome === "unavailable") {
          record.failed = true;
          record.failure = outcome;
          return outcome;
        }
        record.outcome = outcome;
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
        record.failed = false;
        record.completed = true;
        refresh?.();
        return outcome;
      })
      .catch((error: unknown) => {
        record.failed = true;
        record.failure = error;
        throw error;
      });
    record.result = result;
    records.set(key, record);
    return result;
  };
  return Object.assign(run, {
    currentTime,
    needsDecision: (key: string, now = currentTime()) => {
      prune(now);
      const record = records.get(key);
      return record ? record.failed : records.size >= MAX_RECORDS;
    },
    failure: (key: string, now = currentTime()) => {
      prune(now);
      return records.get(key)?.failure;
    },
  });
};

const clearers = new WeakMap<object, ReturnType<typeof makeClearer>>();

export const appReviewClearer = (owner: object, currentTime: () => number) => {
  let clearer = clearers.get(owner);
  if (!clearer) {
    clearer = makeClearer(currentTime);
    clearers.set(owner, clearer);
  }
  return clearer;
};

export const clearPreClearedAppReview = (
  clearer: ReturnType<typeof appReviewClearer>,
  key: string,
  expiresAt: number,
  clear: () => Promise<WorkspaceAppApprovalOutcome>,
  report: (
    outcome: Exclude<WorkspaceAppApprovalOutcome, "unavailable">,
  ) => Promise<AtomCommandResult<unknown, unknown>>,
  refresh: () => void,
  revision?: object,
) => {
  if (expiresAt <= clearer.currentTime()) return;
  return clearer(key, expiresAt, clear, report, clearer.currentTime(), revision, refresh);
};
