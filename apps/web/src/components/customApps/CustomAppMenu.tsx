import { isElectron } from "~/env";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
  type AtomCommandResult,
} from "@t3tools/client-runtime/state/runtime";
import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId } from "@t3tools/contracts";
import { MoreHorizontal } from "lucide-react";
import { useState } from "react";
import { Button } from "~/components/ui/button";
import {
  Menu,
  MenuTrigger,
  MenuPopup,
  MenuGroup,
  MenuGroupLabel,
  MenuRadioGroup,
  MenuRadioItem,
  MenuItem,
  MenuSeparator,
} from "~/components/ui/menu";
import { toastManager } from "~/components/ui/toast";
import { requestConfirmDialog } from "~/confirmDialog";
import { useEnvironmentQuery } from "~/state/query";
import { useAtomCommand } from "~/state/use-atom-command";
import { useEnvironmentHttpBaseUrl, usePrimaryEnvironmentId } from "~/state/environments";
import { customAppMenuState, localPreviewAvailable } from "./customApp.logic";
import {
  customAppsState,
  prepareCustomApp,
  stopCustomApp,
  selectCustomApp,
  resyncCustomApp,
  revertCustomApp,
} from "./customAppsState";

function reportFailure(result: AtomCommandResult<unknown, unknown>) {
  if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
    const error = squashAtomCommandFailure(result);
    toastManager.add({
      type: "error",
      title: "Could not update custom app",
      description: error instanceof Error ? error.message : String(error),
    });
  }
}

export function CustomAppMenu({
  environmentId,
  appId,
  appName,
}: {
  environmentId: EnvironmentId;
  appId: string;
  appName: string;
}) {
  const state = useEnvironmentQuery(customAppsState({ environmentId, input: {} }));
  const record = state.data?.apps[appId];
  const menu = customAppMenuState(record);
  const primaryId = usePrimaryEnvironmentId();
  const localConnection = localPreviewAvailable(useEnvironmentHttpBaseUrl(environmentId));
  const allowLocal = isElectron && environmentId === primaryId && localConnection;
  const canSelect = useAtomValue(selectCustomApp.permissionAtom(environmentId));
  const canResync = useAtomValue(resyncCustomApp.permissionAtom(environmentId));
  const canRevert = useAtomValue(revertCustomApp.permissionAtom(environmentId));
  const canPrepare = useAtomValue(prepareCustomApp.permissionAtom(environmentId));
  const canStop = useAtomValue(stopCustomApp.permissionAtom(environmentId));
  const prepare = useAtomCommand(prepareCustomApp);
  const stop = useAtomCommand(stopCustomApp);
  const select = useAtomCommand(selectCustomApp);
  const resync = useAtomCommand(resyncCustomApp);
  const revert = useAtomCommand(revertCustomApp);
  const [busy, setBusy] = useState(false);
  const unavailable = busy || !state.isSuccess;
  const permissionReason = "This connection does not have permission to change custom apps";
  const selectReason = !canSelect ? permissionReason : menu.customDisabledReason;
  const resyncReason = !canResync ? permissionReason : menu.changesDisabledReason;
  const revertReason = !canRevert ? permissionReason : menu.changesDisabledReason;

  const changeMode = async (mode: string) => {
    if (unavailable || !record || !canSelect || (mode !== "custom" && mode !== "prod")) return;
    if (mode === "custom" && selectReason) return;
    setBusy(true);
    const result = await select({ environmentId, input: { appId, mode } });
    reportFailure(result);
    setBusy(false);
  };
  const sync = async () => {
    if (unavailable || resyncReason) return;
    setBusy(true);
    const result = await resync({ environmentId, input: { appId } });
    reportFailure(result);
    setBusy(false);
    if (result._tag === "Success" && result.value.conflicts.length > 0) {
      toastManager.add({
        type: "error",
        title: "Sync needs conflict resolution",
        description: "Ask the AI to resolve conflicts in your custom app, then publish again.",
      });
    }
  };
  const reset = async () => {
    if (unavailable || revertReason) return;
    const confirmed = await requestConfirmDialog(
      `Revert ${appName} to prod? Deletes your custom changes`,
      { variant: "destructive" },
    );
    if (!confirmed) return;
    setBusy(true);
    const result = await revert({ environmentId, input: { appId } });
    reportFailure(result);
    setBusy(false);
  };

  const localEditing = async () => {
    if (unavailable || (record?.localPreview ? !canStop : !canPrepare)) return;
    setBusy(true);
    const result = record?.localPreview
      ? await stop({ environmentId, input: { appId } })
      : await prepare({ environmentId, input: { appId } });
    reportFailure(result);
    setBusy(false);
  };

  return (
    <Menu>
      <MenuTrigger
        render={<Button variant="ghost" size="icon-xs" aria-label={`${appName} versions`} />}
      >
        <MoreHorizontal />
      </MenuTrigger>
      <MenuPopup align="end">
        <MenuGroup>
          <MenuGroupLabel>
            {state.error
              ? "Custom version unavailable"
              : !state.isSuccess
                ? "Loading custom version…"
                : menu.status}
          </MenuGroupLabel>
          <MenuRadioGroup
            value={record?.mode ?? "prod"}
            onValueChange={(value) => void changeMode(value)}
          >
            <MenuRadioItem
              value="prod"
              disabled={unavailable || !record || !canSelect}
              title={
                !canSelect
                  ? permissionReason
                  : !record
                    ? (menu.customDisabledReason ?? undefined)
                    : undefined
              }
            >
              Production
            </MenuRadioItem>
            <MenuRadioItem
              value="custom"
              disabled={unavailable || selectReason !== null}
              title={selectReason ?? undefined}
            >
              My version
            </MenuRadioItem>
          </MenuRadioGroup>
        </MenuGroup>
        <MenuSeparator />
        <MenuItem
          disabled={unavailable || !allowLocal || (record?.localPreview ? !canStop : !canPrepare)}
          title={
            !allowLocal ? "Local editing requires this desktop’s primary environment" : undefined
          }
          onClick={() => void localEditing()}
        >
          {record?.localPreview ? "Stop local editing" : "Prepare local editing"}
        </MenuItem>
        <MenuItem
          disabled={unavailable || resyncReason !== null}
          title={resyncReason ?? undefined}
          onClick={() => void sync()}
        >
          Sync latest from prod
        </MenuItem>
        <MenuItem
          variant="destructive"
          disabled={unavailable || revertReason !== null}
          title={revertReason ?? undefined}
          onClick={() => void reset()}
        >
          Revert to prod
        </MenuItem>
        {!record && state.isSuccess ? (
          <p className="max-w-64 px-2 py-1.5 text-xs text-muted-foreground">
            {menu.customDisabledReason}
          </p>
        ) : null}
        {state.error ? (
          <p role="alert" className="max-w-64 px-2 py-1.5 text-xs text-destructive">
            {state.error}
          </p>
        ) : null}
      </MenuPopup>
    </Menu>
  );
}
