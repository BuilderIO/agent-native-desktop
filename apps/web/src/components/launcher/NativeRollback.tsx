import { restoreReport, useRestoreRecovery } from "./RestoreRecovery";
import { useGT } from "gt-react";
import { RotateCcwIcon } from "lucide-react";
import { useState } from "react";
import { requestConfirmDialog } from "~/confirmDialog";
import { Button } from "../ui/button";
import {
  nativeExternalListing,
  nativeExternalRollbackEdit,
  nativeExternalStatus,
  type NativeExternalAppId,
  type NativeExternalAppStatus,
} from "./nativeExternalClient";

export function NativeRollback({
  appId,
  state,
  disabled,
  onStatus,
  onRestored,
  onBusyChange,
}: {
  appId: NativeExternalAppId;
  state: NativeExternalAppStatus | null;
  disabled?: boolean;
  onStatus: (status: NativeExternalAppStatus) => void;
  onRestored: () => void;
  onBusyChange?: (busy: boolean) => void;
}) {
  const gt = useGT();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const { chat, recover } = useRestoreRecovery({ appId, modId: "native-profile" });
  const name = nativeExternalListing(appId)?.name ?? appId;
  async function restore() {
    if (disabled || busy || !state?.canRollbackEdit || state.id !== appId) return;
    setBusy(true);
    onBusyChange?.(true);
    setError("");
    function done() {
      setBusy(false);
      onBusyChange?.(false);
    }
    try {
      const confirmed = await Promise.resolve(
        requestConfirmDialog(
          gt("Restore your previous isolated {name} profile files? Starter mods stay as toggled.", {
            name,
          }),
        ),
      ).catch(() => false);
      if (confirmed !== true) return done();
      const reply = await nativeExternalRollbackEdit(appId, state.profileEditId).catch(
        () => undefined,
      );
      const read = async () => {
        const current = await nativeExternalStatus(appId);
        if (current.id !== appId || current.editableWorkspace !== state.editableWorkspace) {
          throw new Error("Profile changed.");
        }
        return current;
      };
      const verified = (current: NativeExternalAppStatus) =>
        current.canRollbackEdit === false &&
        current.mods.length === state.mods.length &&
        state.mods.every((mod) =>
          current.mods.some((item) => item.id === mod.id && item.enabled === mod.enabled),
        ) &&
        (state.profileEditId
          ? current.restoredEditId === state.profileEditId
          : reply?.id === appId && reply.canRollbackEdit === false);
      let current = reply && (await read().catch(() => undefined));
      if (!current || !verified(current)) {
        const recovered = await recover(gt("Check a profile restore"), read, (value) => {
          if (verified(value))
            return restoreReport(
              "ok",
              "The isolated profile was restored and starter mods are unchanged.",
            );
          return restoreReport(
            "failed",
            value.canRollbackEdit && value.profileEditId === state.profileEditId
              ? value.running
                ? "The isolated app is running and the backup is still available. Preserve the backup. Do not quit the app or repeat the restore."
                : "The backup is still available. Preserve both versions and check the isolated profile before asking for new consent."
              : "The original backup is unavailable or changed. Restore is unverified. Do not overwrite the current profile or change starter mods.",
          );
        });
        current = recovered ?? current;
      }
      if (current) onStatus(current);
      if (current && verified(current)) onRestored();
      else setError(gt("Could not verify the restored profile."));
    } catch {
      setError(gt("Could not verify the restored profile."));
    }
    done();
  }
  return (
    <>
      {chat}
      {state?.canRollbackEdit && state.id === appId && (
        <Button
          size="sm"
          variant="ghost-muted"
          disabled={disabled || busy}
          onClick={() => void restore()}
        >
          <RotateCcwIcon className="size-3.5" />
          {busy ? gt("Restoring…") : gt("Undo prompt edits")}
        </Button>
      )}
      {error && (
        <p role="alert" className="text-xs text-destructive">
          {error}
        </p>
      )}
    </>
  );
}
