import { IconAlertTriangle } from "@tabler/icons-react";
import { Alert, AlertTitle, AlertDescription } from "./ui/alert.tsx";
import { Button } from "./ui/button.tsx";
import { isMacPlatform, isWindowsPlatform } from "../lib/platform.ts";
import { panesWithoutScreen } from "../lib/permission-banner.ts";
import type { MacosPrivacyPane } from "../lib/permission-status.ts";
function permissionPaneLabel(pane: MacosPrivacyPane): string {
  return {
    camera: "Camera",
    microphone: "Microphone",
    screen: "Screen",
    speech: "Speech",
    accessibility: "Accessibility",
    "input-monitoring": "Input Monitoring",
  }[pane];
}

export function PermissionRecoveryBanner({
  kind,
  message,
  panes,
  onRetry,
  onOpenPermission,
  onRelaunch,
  grantAlreadyAllowed = false,
}: {
  kind: "recording" | "speech" | "camera";
  message: string;
  panes: MacosPrivacyPane[];
  onRetry: () => void;
  onOpenPermission: (pane: MacosPrivacyPane) => void;
  onRelaunch?: () => void;
  /** macOS already reports screen access granted, so a grant button would be a dead end. */
  grantAlreadyAllowed?: boolean;
}) {
  const title =
    kind === "speech"
      ? "Transcript setup blocked"
      : kind === "camera"
        ? "Camera setup blocked"
        : "Recording setup blocked";
  const uniquePanes = Array.from(new Set(panes));
  // Only the grant button becomes useless once the permission is already granted. The relaunch
  // stays: after enabling Screen Recording, macOS needs the app relaunched before capture works,
  // so this is exactly the state that must still offer "Quit and reopen".
  const offerPanes = grantAlreadyAllowed ? panesWithoutScreen(uniquePanes) : uniquePanes;
  const canOpenPrivacySettings = isMacPlatform() || isWindowsPlatform();

  return (
    <Alert variant="destructive" className="recovery-alert p-2 text-xs">
      <span className="recovery-alert-icon" aria-hidden>
        <IconAlertTriangle size={16} stroke={1.8} />
      </span>
      <div className="recovery-alert-copy">
        <AlertTitle className="mb-0">{title}</AlertTitle>
        <AlertDescription className="recovery-alert-description text-[11px] leading-tight">
          {message}
        </AlertDescription>
        <div className="permission-actions" aria-label="Permission recovery">
          {canOpenPrivacySettings
            ? offerPanes.map((pane) => (
                <Button
                  type="button"
                  key={pane}
                  variant="outline"
                  size="sm"
                  className="permission-action h-7 px-2 text-xs"
                  onClick={() => onOpenPermission(pane)}
                >
                  {permissionPaneLabel(pane)}
                </Button>
              ))
            : null}
          {/* The reference's blocked state has no relaunch action, and one is only useful once macOS already reports
              screen access: before that, relaunching lands on the same block. The banner reads the host's real status
              while it is up, so the button appears exactly when the grant has landed and a restart is what is left. */}
          {isMacPlatform() &&
          uniquePanes.includes("screen") &&
          onRelaunch &&
          grantAlreadyAllowed ? (
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="permission-action h-7 px-2 text-xs"
              onClick={onRelaunch}
            >
              Quit and reopen
            </Button>
          ) : null}
          <Button
            type="button"
            variant="destructive"
            size="sm"
            className="permission-action permission-retry h-7 px-2 text-xs"
            onClick={onRetry}
          >
            Try again
          </Button>
        </div>
      </div>
    </Alert>
  );
}
