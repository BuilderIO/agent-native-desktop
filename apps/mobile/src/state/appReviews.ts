import { createAppReviewCoordinator } from "@t3tools/client-runtime/state/appReviewCoordinator";
import { startAppReviewSubscriptions } from "@t3tools/client-runtime/state/appReviewSubscriptions";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";

import { appAtomRegistry } from "./atom-registry";
import { connectedEnvironmentIdsAtom } from "./presentation";
import { serverEnvironment } from "./server";
import { environmentShell } from "./shell";

export function startAppReviews(): () => void {
  const coordinate = createAppReviewCoordinator(
    appAtomRegistry,
    // Native clients have no signed-in workspace app page to clear a review.
    async () => "unavailable",
    (request, target, reviewOutcome) =>
      runAtomCommand(
        appAtomRegistry,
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
  return startAppReviewSubscriptions(appAtomRegistry, {
    environmentIdsAtom: connectedEnvironmentIdsAtom,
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
