import { startAppReviewSubscriptions } from "@t3tools/client-runtime/state/appReviewSubscriptions";
import { decideWorkspaceAppApproval } from "@agent-native/shell";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import type * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { environmentSummaries } from "../state/presentation";
import { environmentShell } from "../state/shell";
import { serverEnvironment } from "../state/server";
import { createAppReviewCoordinator } from "@t3tools/client-runtime/state/appReviewCoordinator";

export function startPreClearedAppReviews(registry: AtomRegistry.AtomRegistry): () => void {
  const coordinate = createAppReviewCoordinator(
    registry,
    (url, target, app) => decideWorkspaceAppApproval(url, "approve", target.environmentId, app),
    (request, target, reviewOutcome) =>
      runAtomCommand(
        registry,
        serverEnvironment.decideAppActionApproval,
        {
          environmentId: target.environmentId,
          input: {
            threadId: target.threadId,
            id: request.id,
            app: request.app,
            tool: request.tool,
            arguments: request.arguments,
            decision: "approve",
            reviewOutcome,
          },
        },
        { reportFailure: false, reportDefect: false },
      ),
    Date.now,
  );
  return startAppReviewSubscriptions(registry, {
    environmentIdsAtom: environmentSummaries.environmentIdsAtom,
    shellStateAtom: environmentShell.stateValueAtom,
    approvalsAtom: (target) =>
      serverEnvironment.appActionApprovals({
        environmentId: target.environmentId,
        input: { threadId: target.threadId },
      }),
    permissionAtom: serverEnvironment.decideAppActionApproval.permissionAtom,
    coordinate,
  });
}
