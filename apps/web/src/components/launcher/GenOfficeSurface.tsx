import { T, useGT } from "gt-react";
import { useState } from "react";
import { Button } from "../ui/button";
import { formatLauncherError } from "./launcherError";
import { source } from "./sourceClient";

/** GenOffice runs in its own window, so its tab only brings that window back. */
export function GenOfficeSurface() {
  const gt = useGT();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function open() {
    setBusy(true);
    setError("");
    try {
      await source({ action: "genofficeLaunch" });
    } catch (cause) {
      setError(formatLauncherError(cause, gt`Could not open this app. Try again.`));
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="flex h-full flex-col items-center justify-center gap-3 p-4">
      <Button disabled={busy} onClick={() => void open()}>
        {error ? gt`Try again` : <T>Open GenOffice</T>}
      </Button>
      {error && <p role="alert">{error}</p>}
    </div>
  );
}
