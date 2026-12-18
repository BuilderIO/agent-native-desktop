import { DownloadIcon } from "lucide-react";
import { useGT } from "gt-react";
import { useState } from "react";

import { Button } from "../ui/button";
import { toastManager } from "../ui/toast";
import { SettingsRow, SettingsSection } from "./settingsLayout";

/** Desktop only: the bundle is built by the Electron shell from this computer's own logs. */
export function ExportDiagnosticsSection() {
  const gt = useGT();
  const [isExporting, setIsExporting] = useState(false);
  const exportDiagnostics = window.desktopBridge?.exportDiagnostics;
  if (!exportDiagnostics) return null;

  const run = () => {
    setIsExporting(true);
    void exportDiagnostics()
      .catch(() => false)
      .then((saved) => {
        setIsExporting(false);
        if (saved) toastManager.add({ type: "success", title: gt("Diagnostics saved") });
      });
  };

  return (
    <SettingsSection title={gt("Share diagnostics")}>
      <SettingsRow
        title={gt("Export diagnostics")}
        description={gt(
          "Save one .zip with app and system details and recent logs, with tokens and emails removed, to send to the team. Chats, files and sign-in data are never included.",
        )}
        control={
          <Button size="sm" variant="outline" disabled={isExporting} onClick={run}>
            <DownloadIcon />
            {gt("Export…")}
          </Button>
        }
      />
    </SettingsSection>
  );
}
