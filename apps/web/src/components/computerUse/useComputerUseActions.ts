import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
  type AtomCommandResult,
} from "@t3tools/client-runtime/state/runtime";
import type { ComputerUseRequestId } from "@t3tools/contracts/computerUse";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { useGT } from "gt-react";

import { m } from "~/i18n/messages";
import { computerUseEnvironment } from "~/state/computerUse";
import { useAtomCommand } from "~/state/use-atom-command";
import { toastManager } from "../ui/toast";

export function useComputerUseActions(environmentId: EnvironmentId) {
  const gt = useGT();
  const armCommand = useAtomCommand(computerUseEnvironment.arm, { reportFailure: false });
  const respondCommand = useAtomCommand(computerUseEnvironment.respond, { reportFailure: false });

  /** Resolves true when the server accepted the request. */
  const settle = (title: string, result: AtomCommandResult<unknown, unknown>): boolean => {
    if (result._tag !== "Failure") return true;
    if (!isAtomCommandInterrupted(result)) {
      toastManager.add({
        type: "error",
        title,
        description: thrownErrorMessage(squashAtomCommandFailure(result), m) ?? undefined,
      });
    }
    return false;
  };

  return {
    arm: async (threadId: ThreadId) => {
      return settle(
        gt`Could not allow computer use`,
        await armCommand({ environmentId, input: { threadId } }),
      );
    },
    respond: async (
      threadId: ThreadId,
      requestId: ComputerUseRequestId,
      decision: "allow" | "deny",
    ) => {
      return settle(
        gt`Could not send your answer`,
        await respondCommand({ environmentId, input: { threadId, requestId, decision } }),
      );
    },
  };
}
