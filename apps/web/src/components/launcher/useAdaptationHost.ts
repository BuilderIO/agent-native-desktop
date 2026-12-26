import { useAtomValue } from "@effect/atom-react";
import { requestConfirmDialog } from "~/confirmDialog";
import { useOpenLocalWorkspace } from "~/hooks/useOpenLocalWorkspace";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { useQuietThreadShell } from "~/state/entities";
import { localEnvironmentIdAtom } from "~/state/primaryEnvironment";
import { environmentServerConfigsAtom } from "~/state/server";
import { threadEnvironment } from "~/state/threads";
import { useOrchestrationCommand } from "~/state/use-orchestration-command";
import { projectEnvironment } from "~/state/projects";
import { useAtomCommand } from "~/state/use-atom-command";
import { source } from "./sourceClient";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";

export function useAdaptationHost(ref: ScopedThreadRef | null) {
  const thread = useQuietThreadShell(ref);
  const local = useOpenLocalWorkspace();
  const localId = useAtomValue(localEnvironmentIdAtom);
  const configs = useAtomValue(environmentServerConfigsAtom);
  const openScratch = useAtomCommand(projectEnvironment.openScratch, { reportFailure: false });
  const start = useOrchestrationCommand(threadEnvironment.startTurn, { reportFailure: false });
  const interrupt = useOrchestrationCommand(threadEnvironment.interruptTurn, {
    reportFailure: false,
  });
  const cancelQueued = useOrchestrationCommand(threadEnvironment.cancelQueuedRun, {
    reportFailure: false,
  });
  return {
    platform: window.desktopBridge?.getClientPlatform(),
    thread,
    local,
    localId,
    openScratch,
    start,
    cancelQueued,
    interrupt,
    source,
    requestConfirmDialog,
    config: localId ? configs.get(localId) : undefined,
    currentConfig() {
      if (!localId || appAtomRegistry.get(localEnvironmentIdAtom) !== localId) return;
      return appAtomRegistry.get(environmentServerConfigsAtom).get(localId);
    },
  };
}
