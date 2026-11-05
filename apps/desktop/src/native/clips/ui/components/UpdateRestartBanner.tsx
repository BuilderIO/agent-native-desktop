import { IconAlertTriangle } from "@tabler/icons-react";

import { Alert, AlertDescription, AlertTitle } from "./ui/alert.tsx";
import { Button } from "./ui/button.tsx";

// Source app.tsx UpdateRestartBanner: a capture permission failure while an update is waiting
// for a restart shows this instead of the permission banner. Same classes, icon, title and copy;
// the action is named for the app the user actually restarts (the desktop host is Agent-Native).
export function UpdateRestartBanner({
  message,
  onRestart,
}: {
  message: string;
  onRestart: () => void;
}) {
  return (
    <Alert variant="destructive" className="recovery-alert p-2 text-xs">
      <span className="recovery-alert-icon" aria-hidden>
        <IconAlertTriangle size={16} stroke={1.8} />
      </span>
      <div className="recovery-alert-copy">
        <AlertTitle className="mb-0">Restart to finish updating</AlertTitle>
        <AlertDescription className="recovery-alert-description text-[11px] leading-tight">
          {message}
        </AlertDescription>
        <div className="permission-actions">
          <Button
            type="button"
            variant="destructive"
            size="sm"
            className="permission-action permission-retry h-7 px-2 text-xs"
            onClick={onRestart}
          >
            Restart Agent-Native
          </Button>
        </div>
      </div>
    </Alert>
  );
}
