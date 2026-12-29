import { T, useGT } from "gt-react";
import { useEffect, useState } from "react";
import { Button } from "../ui/button";
import { applyEditorUpdate } from "./installedAction";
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
      <GenOfficeUpdate />
    </div>
  );
}

/** What a cancelled or failed install left behind for the next try, with a way to delete it. */
export function GenOfficeBuildFiles({ busy }: { readonly busy: boolean }) {
  const gt = useGT();
  const [bytes, setBytes] = useState(0);
  const [deleting, setDeleting] = useState(false);
  const [error, setError] = useState("");
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Keeps the size in step with files on disk, which the host writes while an install runs.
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

/** A newer GenOffice than the one built here, which only rebuilds when asked. */
export function GenOfficeUpdate() {
  const gt = useGT();
  const [version, setVersion] = useState("");
  const [updating, setUpdating] = useState(false);
  const [failed, setFailed] = useState(false);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Reads the installed edition from the host, which owns it.
  useEffect(() => {
    let current = true;
    void source({ action: "editorStatus", id: "genoffice" }).then(
      (status) => current && setVersion(status.updatePending ? (status.version ?? "") : ""),
      () => current && setVersion(""),
    );
    return () => {
      current = false;
    };
  }, []);
  if (!version) return null;
  function update() {
    setUpdating(true);
    setFailed(false);
    return applyEditorUpdate("genoffice", new AbortController().signal)
      .then((result) => (result.status === "ok" ? setVersion("") : setFailed(true)))
      .catch(() => setFailed(true))
      .finally(() => setUpdating(false));
  }
  return (
    <div className="flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
      <span>
        {updating
          ? gt`Updating GenOffice. This can take a few minutes.`
          : gt`GenOffice ${{ version }} is ready to install.`}
      </span>
      <Button variant="outline" size="sm" disabled={updating} onClick={() => void update()}>
        <T>Update</T>
      </Button>
      {failed && (
        <p role="alert">{gt`Could not update GenOffice. Free at least 7 GB, quit GenOffice, then try again.`}</p>
      )}
    </div>
  );
}
