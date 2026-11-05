import { IconAlertTriangle } from "@tabler/icons-react";
import { Alert, AlertTitle, AlertDescription } from "./ui/alert.tsx";
import { Button } from "./ui/button.tsx";

// Current Clips app ServerUnavailableBanner (app.tsx 5741): shown when a start reports
// RECORDING_SERVER_UNAVAILABLE (lib/recording-request.ts:4) so the user can retry.
export function ServerUnavailableBanner({ onRetry }: { onRetry: () => void }) {
  return (
    <Alert variant="destructive" className="recovery-alert p-2 text-xs">
      <span className="recovery-alert-icon" aria-hidden>
        <IconAlertTriangle size={16} stroke={1.8} />
      </span>
      <div className="recovery-alert-copy">
        <AlertTitle className="mb-0">Clips server unavailable</AlertTitle>
        <AlertDescription className="recovery-alert-description text-[11px] leading-tight">
          Check your connection, then try starting the recording again.
        </AlertDescription>
        <div className="permission-actions" aria-label="Server recovery">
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
