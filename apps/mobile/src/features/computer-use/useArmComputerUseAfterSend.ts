import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { useGT } from "gt-react-native";

import * as Dialog from "../../components/ui/Dialog";
import {
  clearComputerUsePrearm,
  computerUseEnvironment,
  isComputerUsePrearmRequested,
} from "../../state/computerUse";
import { getComposerDraftSnapshot } from "../../state/use-composer-drafts";
import { useAtomCommand } from "../../state/use-atom-command";
import { startsWithComputerUsePrompt } from "./computerUsePresentation";

// A new task is queued before the host has the thread, so the first arm can land too early.
const ARM_RETRY_DELAYS_MS = [1_500, 3_000, 6_000] as const;

const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * Call the result with the draft key before the send clears the draft: it keeps the "Use my
 * computer" choice only while that prompt is still in the text. The function it returns arms the
 * thread after the send, with no prompt, since the user already chose it.
 */
export function useArmComputerUseAfterSend() {
  const gt = useGT();
  const arm = useAtomCommand(computerUseEnvironment.arm, {
    label: "arm computer use",
    reportFailure: false,
  });
  return function prepareArm(draftKey: string | null) {
    const wanted =
      draftKey !== null &&
      isComputerUsePrearmRequested(draftKey) &&
      startsWithComputerUsePrompt(getComposerDraftSnapshot(draftKey).text);
    return async (target: {
      readonly environmentId: EnvironmentId;
      readonly threadId: ThreadId;
    }) => {
      if (draftKey === null || !wanted) return;
      clearComputerUsePrearm(draftKey);
      for (let attempt = 0; attempt <= ARM_RETRY_DELAYS_MS.length; attempt += 1) {
        const result = await arm({
          environmentId: target.environmentId,
          input: { threadId: target.threadId },
        });
        if (result._tag === "Success") return;
        const delay = ARM_RETRY_DELAYS_MS[attempt];
        if (delay === undefined) break;
        await wait(delay);
      }
      Dialog.alert(
        gt`Could not turn on computer use`,
        gt`The agent will ask before it uses your computer.`,
      );
    };
  };
}
