import { useGT } from "gt-react";
import { RotateCcwIcon } from "lucide-react";
import { useState } from "react";
import { requestConfirmDialog } from "~/confirmDialog";
import { Button } from "../ui/button";
import {
  nativeExternalListing,
  nativeExternalRollbackEdit,
  type NativeExternalAppId,
  type NativeExternalAppStatus,
} from "./nativeExternalClient";

export function NativeRollback({
  appId,
  state,
  disabled,
  onRestored,
  onBusyChange,
}: {
  appId: NativeExternalAppId;
  state: NativeExternalAppStatus | null;
  disabled?: boolean;
  onRestored: (status: NativeExternalAppStatus) => void;
  onBusyChange?: (busy: boolean) => void;
}) {
  const gt = useGT();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  if (!state?.canRollbackEdit || state.id !== appId) return null;
  const name = nativeExternalListing(appId)?.name ?? appId;
  async function restore() {
    if (disabled || busy) return;
    setBusy(true);
    onBusyChange?.(true);
    setError("");
    try {
      const confirmed = await requestConfirmDialog(
        gt("Restore your previous isolated {name} profile files? Starter mods stay as toggled.", {
          name,
        }),
      );
      if (confirmed !== true) return;
      const next = await nativeExternalRollbackEdit(appId);
      if (next.id === appId) onRestored(next);
      else setError(gt("Could not restore {name} profile files.", { name }));
    } catch (cause) {
      setError(
        cause instanceof Error
          ? cause.message
          : gt("Could not restore {name} profile files.", { name }),
      );
    } finally {
      setBusy(false);
      onBusyChange?.(false);
    }
  }

  return (
    <>
      <Button
        size="sm"
        variant="ghost-muted"
        disabled={disabled || busy}
        onClick={() => void restore()}
      >
        <RotateCcwIcon className="size-3.5" />
        {busy ? gt("Restoring…") : gt("Undo prompt edits")}
      </Button>
      {error && (
        <p role="alert" className="text-xs text-destructive">
          {error}
        </p>
      )}
    </>
  );
}
