import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";

import { computerUseEnvironment } from "~/state/computerUse";
import { usePrimaryEnvironmentId } from "~/state/environments";
import { useAtomCommand } from "~/state/use-atom-command";
import { usePermissionStatus } from "../permissions/usePermissionStatus";

const NOT_GRANTED = { accessibility: false, screenRecording: false };
const REQUIRED = ["accessibility", "screenRecording"] as const;

export type ComputerUsePermissionKind = (typeof REQUIRED)[number];

/**
 * The desktop shell reads and requests the permissions for this Mac. Anywhere else, or for an
 * environment on another machine, only that server's report is available and nothing can be
 * requested from here.
 */
export function useComputerUsePermissions(environmentId: EnvironmentId | null, enabled: boolean) {
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const readServerStatus = useAtomCommand(computerUseEnvironment.status, { reportFailure: false });
  const bridge =
    typeof window === "undefined" || environmentId !== primaryEnvironmentId
      ? undefined
      : window.desktopBridge;
  const local = bridge !== undefined;
  const permissions = usePermissionStatus(
    async () => {
      if (bridge !== undefined) return bridge.getComputerUsePermissions();
      if (environmentId === null) throw new Error("No environment");
      const result = await readServerStatus({ environmentId, input: {} });
      if (result._tag === "Failure") throw squashAtomCommandFailure(result);
      const reported = result.value.status.permissions;
      return {
        accessibility: reported.accessibility === "granted",
        screenRecording: reported.screenRecording === "granted",
      };
    },
    NOT_GRANTED,
    enabled,
  );
  return {
    status: permissions.status,
    error: permissions.error,
    ready: permissions.isReady(REQUIRED),
    local,
    request: (kind: ComputerUsePermissionKind) =>
      bridge?.requestComputerUsePermission(
        kind === "screenRecording" ? "screen-recording" : "accessibility",
      ),
  };
}
