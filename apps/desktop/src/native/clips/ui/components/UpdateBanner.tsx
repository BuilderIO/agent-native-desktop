import { IconDownload, IconLoader2, IconRefresh } from "@tabler/icons-react";
import { useState } from "react";

import { updateBannerView, type UpdateStatus } from "../lib/update-status.ts";
import { Alert, AlertDescription, AlertTitle } from "./ui/alert.tsx";
import { Button } from "./ui/button.tsx";

// Source components/UpdateBanner.tsx, rendered by app.tsx:5342 right after <Header>. The
// source's useUpdateStatus hook becomes the status the recorder controller maps from the
// shell's update state, and Retry/Update go over the recorder bridge instead of the Tauri
// updater and process plugins.
export function UpdateBanner({
  status,
  onRetry,
  onInstall,
}: {
  status: UpdateStatus;
  onRetry: () => void;
  onInstall: (version: string) => void;
}) {
  const [dismissedErrorMessage, setDismissedErrorMessage] = useState<string | null>(null);
  const view = updateBannerView(status, dismissedErrorMessage);

  if (view.kind === "hidden") return null;

  if (view.kind === "error") {
    return (
      <Alert variant="destructive" className="update-banner update-banner--error p-2 text-xs">
        <span className="update-banner-icon" aria-hidden>
          <IconRefresh size={16} stroke={1.8} />
        </span>
        <div className="update-banner-copy">
          <AlertTitle className="mb-0">Update check failed</AlertTitle>
          <AlertDescription className="update-banner-description text-[11px] leading-tight">
            {view.message}
          </AlertDescription>
        </div>
        <div className="update-banner-actions">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={() => setDismissedErrorMessage(view.message)}
          >
            Dismiss
          </Button>
          <Button type="button" variant="outline" size="sm" onClick={onRetry}>
            Retry
          </Button>
        </div>
      </Alert>
    );
  }

  if (view.kind === "available") {
    return (
      <Alert className="update-banner update-banner--pending p-2 text-xs">
        <span className="update-banner-icon" aria-hidden>
          <IconDownload size={16} stroke={1.8} />
        </span>
        <div className="update-banner-copy">
          <AlertTitle className="mb-0">Update available</AlertTitle>
          <AlertDescription className="update-banner-description text-[11px] leading-tight">
            Downloading the latest version…
          </AlertDescription>
        </div>
      </Alert>
    );
  }

  if (view.kind === "downloading") {
    return (
      <Alert className="update-banner update-banner--pending p-2 text-xs">
        <span className="update-banner-icon" aria-hidden>
          <IconLoader2 size={16} stroke={1.8} className="animate-spin" />
        </span>
        <div className="update-banner-copy">
          <AlertTitle className="mb-0">Downloading update</AlertTitle>
          <AlertDescription className="update-banner-description text-[11px] leading-tight">
            {view.percent}% complete
          </AlertDescription>
        </div>
      </Alert>
    );
  }

  return (
    <Alert className="update-banner update-banner--ready p-2 text-xs">
      <div className="update-banner-copy">
        <AlertTitle className="mb-0">Update ready</AlertTitle>
      </div>
      <div className="update-banner-actions">
        <Button
          type="button"
          size="sm"
          className="h-8 px-2.5 text-xs"
          onClick={() => onInstall(view.version)}
        >
          Update
        </Button>
      </div>
    </Alert>
  );
}
