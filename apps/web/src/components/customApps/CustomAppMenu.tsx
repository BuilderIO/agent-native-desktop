import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
  type AtomCommandResult,
} from "@t3tools/client-runtime/state/runtime";
import { useAtomValue } from "@effect/atom-react";
import {
  CUSTOM_APP_SIGN_IN_PROMPT,
  type CustomAppGithubAuth,
  type CustomAppGithubSignIn,
  type EnvironmentId,
} from "@t3tools/contracts";
import { MoreHorizontal } from "lucide-react";
import { useEffect, useEffectEvent, useState } from "react";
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
import { ensureLocalApi } from "~/localApi";
import { customAppMenuState } from "./customApp.logic";
import {
  customAppsGithubAuth,
  customAppsGithubSignIn,
  customAppsState,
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
  const canSelect = useAtomValue(selectCustomApp.permissionAtom(environmentId));
  const canResync = useAtomValue(resyncCustomApp.permissionAtom(environmentId));
  const canRevert = useAtomValue(revertCustomApp.permissionAtom(environmentId));
  const select = useAtomCommand(selectCustomApp);
  const resync = useAtomCommand(resyncCustomApp);
  const revert = useAtomCommand(revertCustomApp);
  const checkGithub = useAtomCommand(customAppsGithubAuth);
  const startGithubSignIn = useAtomCommand(customAppsGithubSignIn);
  const canSignIn = useAtomValue(customAppsGithubSignIn.permissionAtom(environmentId));
  const [busy, setBusy] = useState(false);
  const [open, setOpen] = useState(false);
  const [github, setGithub] = useState<CustomAppGithubAuth | null>(null);
  const [deviceCode, setDeviceCode] = useState<CustomAppGithubSignIn | null>(null);
  const awaitingSignIn = open && deviceCode !== null && github?.signedIn !== true;
  const refreshGithub = useEffectEvent(async () => {
    const result = await checkGithub({ environmentId, input: {} });
    if (result._tag === "Success") {
      setGithub(result.value);
      if (result.value.signedIn) setDeviceCode(null);
    } else reportFailure(result);
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- polls gh until the browser sign-in finishes
  useEffect(() => {
    if (!awaitingSignIn) return;
    const timer = setInterval(() => void refreshGithub(), 3000);
    return () => clearInterval(timer);
  }, [awaitingSignIn]);
  const signIn = async () => {
    const result = await startGithubSignIn({ environmentId, input: {} });
    if (result._tag !== "Success") return reportFailure(result);
    setDeviceCode(result.value);
    try {
      await ensureLocalApi().shell.openExternal(result.value.url);
    } catch {
      // The code and link stay visible in the menu for manual use.
    }
  };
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

  return (
    <Menu
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (next) void refreshGithub();
      }}
    >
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
              value="custom"
              disabled={unavailable || selectReason !== null}
              title={selectReason ?? undefined}
            >
              Use custom version
            </MenuRadioItem>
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
              Use prod version
            </MenuRadioItem>
          </MenuRadioGroup>
        </MenuGroup>
        <MenuSeparator />
        {github && !github.signedIn ? (
          <>
            {deviceCode ? (
              <p role="status" className="max-w-64 px-2 py-1.5 text-xs">
                Enter <span className="font-mono font-medium">{deviceCode.code}</span> at{" "}
                {deviceCode.url.replace("https://", "")}
              </p>
            ) : null}
            <MenuItem
              closeOnClick={false}
              disabled={!canSignIn}
              title={!canSignIn ? permissionReason : undefined}
              onClick={() => void signIn()}
            >
              {CUSTOM_APP_SIGN_IN_PROMPT}
            </MenuItem>
            <MenuSeparator />
          </>
        ) : null}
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
