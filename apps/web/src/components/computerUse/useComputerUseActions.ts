import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
  type AtomCommandResult,
} from "@t3tools/client-runtime/state/runtime";
import type { ComputerUseRequestId, EnvironmentId, ThreadId } from "@t3tools/contracts";
import { useGT } from "gt-react";

import { m } from "~/i18n/messages";
import { computerUseEnvironment, setComputerUseStopRequested } from "~/state/computerUse";
import { useAtomCommand } from "~/state/use-atom-command";
import { toastManager } from "../ui/toast";

export function useComputerUseActions(environmentId: EnvironmentId) {
  const gt = useGT();
  const armCommand = useAtomCommand(computerUseEnvironment.arm, { reportFailure: false });
  const stopCommand = useAtomCommand(computerUseEnvironment.stop, { reportFailure: false });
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
      const armed = settle(
        gt("Could not allow computer use"),
        await armCommand({ environmentId, input: { threadId } }),
      );
      if (armed) setComputerUseStopRequested(environmentId, threadId, false);
      return armed;
    },
    /** Hides the thread's strip at once; the server answer only matters when it fails. */
    stop: async (threadId: ThreadId) => {
      setComputerUseStopRequested(environmentId, threadId, true);
      const stopped = settle(
        gt("Could not stop computer use"),
        await stopCommand({ environmentId, input: { threadId } }),
      );
      if (!stopped) setComputerUseStopRequested(environmentId, threadId, false);
      return stopped;
    },
    respond: async (
      threadId: ThreadId,
      requestId: ComputerUseRequestId,
      decision: "allow" | "deny",
    ) => {
      const answered = settle(
        gt("Could not send your answer"),
        await respondCommand({ environmentId, input: { threadId, requestId, decision } }),
      );
      if (answered && decision === "allow") {
        setComputerUseStopRequested(environmentId, threadId, false);
      }
      return answered;
    },
  };
}
