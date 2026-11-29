import { useGT } from "gt-react";

import { MacAccessibilityIcon, MacScreenRecordingIcon } from "../Icons";
import { PermissionChecklist } from "../permissions/PermissionChecklist";
import type { useComputerUsePermissions } from "./useComputerUsePermissions";

export function ComputerUsePermissionList({
  permissions,
}: {
  readonly permissions: ReturnType<typeof useComputerUsePermissions>;
}) {
  const gt = useGT();
  return (
    <div className="space-y-2">
      <PermissionChecklist
        busy={!permissions.local}
        permissions={[
          {
            id: "accessibility",
            icon: <MacAccessibilityIcon className="size-8 shrink-0 drop-shadow-sm" />,
            title: gt("Accessibility"),
            description: gt("Click, type, and read controls in other apps."),
            granted: permissions.status.accessibility,
            onAllow: () => void permissions.request("accessibility"),
          },
          {
            id: "screenRecording",
            icon: <MacScreenRecordingIcon className="size-8 shrink-0 drop-shadow-sm" />,
            title: gt("Screen Recording"),
            description: gt("See what's on your screen."),
            granted: permissions.status.screenRecording,
            onAllow: () => void permissions.request("screenRecording"),
          },
        ]}
      />
      {!permissions.local ? (
        <p role="status" className="text-xs text-muted-foreground">
          {gt("Allow these on the computer that runs Agent-Native.")}
        </p>
      ) : null}
      {permissions.error ? (
        <p role="status" className="text-xs text-muted-foreground">
          {permissions.error}
        </p>
      ) : null}
    </div>
  );
}
