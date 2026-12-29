import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import type { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { useEffect, useState } from "react";
import { useStableCallback } from "../../hooks/useStableCallback";
import { readConnectAi, requestConnectAi, subscribeConnectAi } from "../../lib/connectAi";

/**
 * Opens Connect AI for a message whose provider is not installed or signed in, and resolves true
 * once the composer has switched to an account that can take it. Resolves false when the person
 * closes setup, so a later sign-in never sends the message.
 */
export function useConnectAiBeforeSend(input: {
  readonly environmentId: EnvironmentId;
  readonly appId: string | undefined;
  readonly instanceId: ProviderInstanceId | null;
  readonly needsSetup: boolean;
  readonly isCurrentThread: () => boolean;
  readonly onConnected: (selection: ModelSelection | null) => void;
}) {
  const [connected, setConnected] = useState<{ settle: (ready: boolean) => void } | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- resumes the send only after the composer has rendered with the account connected in the dialog
  useEffect(() => {
    connected?.settle(!input.needsSetup);
  }, [connected, input.needsSetup]);

  return useStableCallback(async () => {
    const answer = Promise.withResolvers<boolean>();
    let accepted = false;
    requestConnectAi({
      environmentId: input.environmentId,
      appId: input.appId,
      onConnected: (_plan, selection, instanceIdWithoutModel) => {
        // An account whose models have not arrived can only take over its own unsent message.
        if (
          !input.isCurrentThread() ||
          (selection === null && instanceIdWithoutModel !== input.instanceId)
        )
          return;
        accepted = true;
        input.onConnected(selection);
        setConnected({ settle: answer.resolve });
      },
    });
    const request = readConnectAi();
    const unsubscribe = subscribeConnectAi(() => {
      if (readConnectAi() === request) return;
      // Finishing setup also closes it, just before onConnected runs.
      queueMicrotask(() => {
        if (!accepted) answer.resolve(false);
      });
    });
    const ready = await answer.promise;
    unsubscribe();
    return ready;
  });
}
