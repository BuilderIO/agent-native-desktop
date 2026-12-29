import {
  isPreClearedAppReview,
  type AppActionApprovalDecisionInput,
  type PendingAppActionApproval,
} from "@t3tools/contracts/agentNativeApps";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { AtomCommandResult } from "./runtime.ts";
import { squashAtomCommandFailure } from "./runtime.ts";
import { appReviewClearer, clearPreClearedAppReview } from "./appReviewClearer.ts";

type WorkspaceAppApprovalOutcome = NonNullable<AppActionApprovalDecisionInput["reviewOutcome"]>;

export const createAppReviewCoordinator = (
  owner: object,
  clear: (
    url: string,
    target: ScopedThreadRef,
    app: string,
  ) => Promise<WorkspaceAppApprovalOutcome>,
  report: (
    request: PendingAppActionApproval,
    target: ScopedThreadRef,
    outcome: WorkspaceAppApprovalOutcome,
  ) => Promise<AtomCommandResult<unknown, unknown>>,
  currentTime: () => number,
) => {
  const clearer = appReviewClearer(owner, currentTime);
  const fallbacks = new Map<string, { expiresAt: number; promise: Promise<void> }>();
  return async (
    target: ScopedThreadRef,
    requests: ReadonlyArray<PendingAppActionApproval>,
    revision: object,
    refresh: () => void,
  ) => {
    for (const [key, record] of fallbacks)
      if (record.expiresAt <= currentTime()) fallbacks.delete(key);
    await Promise.all(
      requests.map(async (request) => {
        if (
          request.kind !== "app_review" ||
          !isPreClearedAppReview(request) ||
          request.expiresAt <= currentTime()
        )
          return;
        const key = JSON.stringify([target.environmentId, target.threadId, request.id]);
        const fallback = () => {
          let pending = fallbacks.get(key)?.promise;
          if (!pending) {
            pending = report(request, target, "unavailable").then((result) => {
              if (result._tag === "Failure") throw squashAtomCommandFailure(result);
              refresh();
            });
            fallbacks.set(key, { expiresAt: request.expiresAt, promise: pending });
            void pending.catch(() => fallbacks.delete(key));
          }
          return pending;
        };
        try {
          const outcome = await clearPreClearedAppReview(
            clearer,
            key,
            request.expiresAt,
            () => clear(request.url, target, request.app),
            (outcome) => report(request, target, outcome),
            refresh,
            revision,
          );
          if (outcome === "unavailable") await fallback();
        } catch {
          // A failed clear or receipt needs a visible recovery path, never another silent approval.
          await fallback().catch(() => {});
        }
      }),
    );
  };
};
