import { IconAlertTriangle } from "@tabler/icons-react";
import { Alert, AlertTitle, AlertDescription } from "./ui/alert.tsx";
import { Button } from "./ui/button.tsx";

// Current Clips app SessionExpiredBanner (app.tsx 5714): shown when a start reports
// RECORDING_SESSION_EXPIRED (lib/recording-request.ts:3) so the user can sign in again.
export function SessionExpiredBanner({ onReconnect }: { onReconnect: () => void }) {
  return (
    <Alert variant="destructive" className="recovery-alert p-2 text-xs">
      <span className="recovery-alert-icon" aria-hidden>
        <IconAlertTriangle size={16} stroke={1.8} />
      </span>
      <div className="recovery-alert-copy">
        <AlertTitle className="mb-0">Session expired</AlertTitle>
        <AlertDescription className="recovery-alert-description text-[11px] leading-tight">
          Sign in again to start recording.
        </AlertDescription>
        <div className="permission-actions" aria-label="Session recovery">
          <Button
            type="button"
            variant="destructive"
            size="sm"
            className="permission-action permission-retry h-7 px-2 text-xs"
            onClick={onReconnect}
          >
            Sign in again
          </Button>
        </div>
      </div>
    </Alert>
  );
}
