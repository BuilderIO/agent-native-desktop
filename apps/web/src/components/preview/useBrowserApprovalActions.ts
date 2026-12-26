import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type {
  BrowserApprovalDecision,
  BrowserApprovalId,
} from "@t3tools/contracts/browserApproval";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { useGT } from "gt-react";

import { m } from "~/i18n/messages";
import { browserApprovalEnvironment, setBrowserApprovalAnswered } from "~/state/browserApprovals";
import { useAtomCommand } from "~/state/use-atom-command";
import { toastManager } from "../ui/toast";

export function useBrowserApprovalActions(environmentId: EnvironmentId) {
  const gt = useGT();
  const respondCommand = useAtomCommand(browserApprovalEnvironment.respond, {
    reportFailure: false,
  });

  /** Hides the card at once; it comes back, with a toast, only if the server refuses the answer. */
  return {
    respond: async (
      threadId: ThreadId,
      approvalId: BrowserApprovalId,
      decision: BrowserApprovalDecision,
    ) => {
      setBrowserApprovalAnswered(approvalId, true);
      const result = await respondCommand({
        environmentId,
        input: { threadId, approvalId, decision },
      });
      if (result._tag !== "Failure") return true;
      setBrowserApprovalAnswered(approvalId, false);
      if (!isAtomCommandInterrupted(result)) {
        toastManager.add({
          type: "error",
          title: gt`Could not send your answer`,
          description: thrownErrorMessage(squashAtomCommandFailure(result), m) ?? undefined,
        });
      }
      return false;
    },
  };
}
