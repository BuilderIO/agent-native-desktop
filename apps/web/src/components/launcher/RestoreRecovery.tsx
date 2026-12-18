import { useState } from "react";
import { readPrimaryEnvironmentId, usePrimaryEnvironmentId } from "~/state/environments";
import { BackgroundChat } from "./BackgroundChat";
import { hasBackgroundAction, runBackgroundAction } from "./backgroundAction";

type RestoreScope = {
  readonly appId: string;
  readonly modId: "checkpoint-history" | "native-profile";
};

// Tool receipts go to the agent, never directly to the UI.
export function restoreReport(status: "ok" | "failed", message: string) {
  return { status, message };
}
type Diagnosis = ReturnType<typeof restoreReport>;

// The original transaction may have committed before its reply was lost. Only hand
// the agent a fresh read of that app, never the mutation or its private diagnostics.
async function recoverRestore<T>(
  scope: RestoreScope,
  onThread: () => void,
  title: string,
  read: () => Promise<T>,
  diagnose: (value: T) => Diagnosis,
) {
  let observed: T | undefined;
  // oxlint-disable-next-line t3code/no-untranslated-copy -- agent tool receipt
  const cancelled = { status: "declined", message: "Cancelled" } as const;
  await runBackgroundAction({
    ...scope,
    action: "restore",
    title,
    onThread,
    retryable: false,
    execute: async (signal) => {
      if (signal.aborted) return cancelled;
      const value = await read().catch(() => undefined);
      if (signal.aborted) return cancelled;
      if (!value)
        return restoreReport(
          "failed",
          "The local state is unavailable. Keep existing files and check the connection before reading again.",
        );
      observed = value;
      return diagnose(value);
    },
  }).catch(() => undefined);
  return observed;
}

export function useRestoreRecovery({ appId, modId }: RestoreScope) {
  const environmentId = usePrimaryEnvironmentId();
  const scope = { appId, modId, action: "restore" as const };
  const [linked, setLinked] = useState(() => hasBackgroundAction(scope));
  function recover<T>(title: string, read: () => Promise<T>, diagnose: (value: T) => Diagnosis) {
    if (environmentId !== readPrimaryEnvironmentId()) return Promise.resolve(undefined);
    return recoverRestore(scope, () => setLinked(true), title, read, diagnose);
  }
  return { chat: linked && <BackgroundChat {...scope} />, recover, linked };
}
