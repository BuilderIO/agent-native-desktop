import { type ComputerUseSession } from "@t3tools/contracts/computerUse";
import { type EnvironmentId, type ThreadId } from "@t3tools/contracts/baseSchemas";
import { useGT } from "gt-react-native";
import { useState } from "react";

import * as Dialog from "../../components/ui/Dialog";
import { computerUseEnvironment } from "../../state/computerUse";
import { useAtomCommand } from "../../state/use-atom-command";

/**
 * Stop for a thread's computer-use session. It hides control the moment it is pressed and comes
 * back only if the host fails the request, so the user never waits on a round trip to be told
 * the agent let go. `onInterrupt` also ends the thread's running turn.
 */
export function useStopComputerUse(input: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly session: ComputerUseSession | null;
  readonly onInterrupt?: (() => void) | undefined;
}) {
  const gt = useGT();
  const { environmentId, threadId, session, onInterrupt } = input;
  const stop = useAtomCommand(computerUseEnvironment.stop, {
    label: "stop computer use",
    reportFailure: false,
  });
  const [requested, setRequested] = useState(false);
  // The host's own answer replaces the optimistic one.
  const confirmed =
    session === null || session.status === "stopped" || !session.armed || session.pending !== null;
  if (requested && confirmed) setRequested(false);

  const stopNow = () => {
    if (requested) return;
    setRequested(true);
    onInterrupt?.();
    void stop({ environmentId, input: { threadId } }).then((result) => {
      if (result._tag === "Success") return;
      setRequested(false);
      Dialog.alert(
        gt`Could not stop computer use`,
        gt`The agent may still be controlling the computer. Try Stop again.`,
      );
    });
  };
  return { stopping: requested, stop: stopNow };
}
