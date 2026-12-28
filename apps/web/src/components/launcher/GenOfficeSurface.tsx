import { T, useGT } from "gt-react";
import { useEffect, useState } from "react";
import { Button } from "../ui/button";
import { formatLauncherError } from "./launcherError";
import { source } from "./sourceClient";

/** GenOffice runs in its own window, so its tab only brings that window back. */
export function GenOfficeSurface() {
  const gt = useGT();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  function open() {
    setBusy(true);
    setError("");
    return source({ action: "genofficeLaunch" })
      .catch((cause: unknown) =>
        setError(formatLauncherError(cause, gt`Could not open this app. Try again.`)),
      )
      .finally(() => setBusy(false));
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

/** What a cancelled or failed install left behind for the next try, with a way to delete it. */
export function GenOfficeBuildFiles({ busy }: { readonly busy: boolean }) {
  const gt = useGT();
  const [bytes, setBytes] = useState(0);
  const [deleting, setDeleting] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    if (busy) return;
    let current = true;
    void source({ action: "genofficeBuildFiles" }).then(
      (result) => current && setBytes(result.genofficeBuildFiles ?? 0),
      () => current && setBytes(0),
    );
    return () => {
      current = false;
    };
  }, [busy]);
  if (busy || bytes < 1_000_000) return null;
  const size = new Intl.NumberFormat(undefined, {
    style: "unit",
    unit: bytes < 1_000_000_000 ? "megabyte" : "gigabyte",
    maximumFractionDigits: bytes < 1_000_000_000 ? 0 : 1,
  }).format(bytes / (bytes < 1_000_000_000 ? 1_000_000 : 1_000_000_000));
  function remove() {
    setDeleting(true);
    setError("");
    return source({ action: "genofficeDeleteBuildFiles" })
      .then((result) => setBytes(result.genofficeBuildFiles ?? 0))
      .catch((cause: unknown) =>
        setError(formatLauncherError(cause, gt`Could not delete the build files. Try again.`)),
      )
      .finally(() => setDeleting(false));
  }
  return (
    <div className="flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
      <span>{gt`Build files kept for your next try use ${{ size }}.`}</span>
      <Button variant="outline" size="sm" disabled={deleting} onClick={() => void remove()}>
        <T>Delete build files</T>
      </Button>
      {error && <p role="alert">{error}</p>}
    </div>
  );
}
