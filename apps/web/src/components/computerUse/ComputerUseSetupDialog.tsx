import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { T, useGT } from "gt-react";

import { useUpdateEnvironmentSettings } from "~/hooks/useSettings";
import { Button } from "../ui/button";
import { Dialog, DialogDescription } from "../ui/dialog";
import { WizardFooter, WizardHeader, WizardPanel, WizardPopup } from "../ui/wizard";
import { ComputerUsePermissionList } from "./ComputerUsePermissionList";
import { useComputerUsePermissions } from "./useComputerUsePermissions";

export function ComputerUseSetupDialog({
  environmentId,
  open,
  onOpenChange,
}: {
  readonly environmentId: EnvironmentId;
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
}) {
  const gt = useGT();
  const permissions = useComputerUsePermissions(environmentId, open);
  const updateSettings = useUpdateEnvironmentSettings(environmentId);
  const finish = () => {
    if (permissions.ready) updateSettings({ computerUseOnboardingCompleted: true });
    onOpenChange(false);
  };
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <WizardPopup>
        <WizardHeader title={gt`Set up computer use`} />
        <WizardPanel>
          <div className="space-y-4 text-sm">
            <DialogDescription>
              <T>
                Agents can see and control apps on this Mac. Each thread asks before its first
                action, and Stop ends it at any time.
              </T>
            </DialogDescription>
            <ComputerUsePermissionList permissions={permissions} />
          </div>
        </WizardPanel>
        <WizardFooter>
          <Button variant={permissions.ready ? "default" : "ghost"} onClick={finish}>
            {permissions.ready ? gt`Done` : gt`Finish later`}
          </Button>
        </WizardFooter>
      </WizardPopup>
    </Dialog>
  );
}
