import type { EnvironmentId } from "@t3tools/contracts";
import { T } from "gt-react";

import { useUpdateEnvironmentSettings } from "../../hooks/useSettings";
import { ComputerUsePermissionList } from "../computerUse/ComputerUsePermissionList";
import { useComputerUsePermissions } from "../computerUse/useComputerUsePermissions";
import { Button } from "../ui/button";

/**
 * Optional permission setup during first run. Either button ends it for good, so a skip is never asked
 * again; the same permissions stay reachable from Settings and the chat suggestion.
 */
export function ComputerUseOnboardingStep({
  environmentId,
  busy,
  onDone,
}: {
  readonly environmentId: EnvironmentId;
  readonly busy: boolean;
  readonly onDone: () => void;
}) {
  const permissions = useComputerUsePermissions(environmentId, true);
  const updateSettings = useUpdateEnvironmentSettings(environmentId);
  const leave = () => {
    updateSettings({ computerUseOnboardingCompleted: true });
    onDone();
  };
  return (
    <div className="mt-7 flex flex-col gap-3">
      <section className="rounded-2xl border border-border/80 bg-card p-4 shadow-xs">
        <ComputerUsePermissionList permissions={permissions} />
      </section>
      <div className="mt-2 flex items-center justify-end gap-2 pt-1">
        {permissions.ready ? (
          <Button size="lg" variant="contrast" disabled={busy} onClick={leave}>
            <T>Continue</T>
          </Button>
        ) : (
          <Button size="xs" variant="ghost-subtle" disabled={busy} onClick={leave}>
            <T>Skip for now</T>
          </Button>
        )}
      </div>
    </div>
  );
}
