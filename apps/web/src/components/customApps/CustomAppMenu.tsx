import { useAtomValue } from "@effect/atom-react";
import { customAppShareModPrompt } from "@t3tools/client-runtime/custom-app-share-mod";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
  type AtomCommandResult,
} from "@t3tools/client-runtime/state/runtime";
import {
  CUSTOM_APP_SIGN_IN_PROMPT,
  type CustomAppGithubAuth,
  type CustomAppGithubSignIn,
  type EnvironmentId,
} from "@t3tools/contracts";
import { IconVersions } from "@tabler/icons-react";
import { msg, T, useGT, Var } from "gt-react";
import { useEffect, useEffectEvent, useState, type ReactNode } from "react";

import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import {
  Menu,
  MenuTrigger,
  MenuPopup,
  MenuGroup,
  MenuGroupLabel,
  MenuRadioGroup,
  MenuRadioItem,
  MenuRadioItemIndicator,
  MenuItem,
  MenuSeparator,
} from "~/components/ui/menu";
import { toastManager } from "~/components/ui/toast";
import { Tooltip, TooltipPopup, TooltipTrigger } from "~/components/ui/tooltip";
import { requestConfirmDialog } from "~/confirmDialog";
import { isElectron } from "~/env";
import { useHandleNewThread } from "~/hooks/useHandleNewThread";
import { m } from "~/i18n/messages";
import { ensureLocalApi } from "~/localApi";
import { useEnvironmentHttpBaseUrl, usePrimaryEnvironmentId } from "~/state/environments";
import { useEnvironmentQuery } from "~/state/query";
import { useAtomCommand } from "~/state/use-atom-command";

import { customAppMenuState, localPreviewAvailable } from "./customApp.logic";
import {
  customAppsGithubAuth,
  customAppsGithubSignIn,
  customAppsState,
  prepareCustomApp,
  stopCustomApp,
  selectCustomApp,
  resyncCustomApp,
  revertCustomApp,
  revertCustomAppMod,
} from "./customAppsState";

function DisabledReason({ reason, children }: { reason: string | null; children: ReactNode }) {
  if (!reason) return children;
  return (
    <Tooltip>
      <TooltipTrigger render={<span className="block" />}>{children}</TooltipTrigger>
      <TooltipPopup side="left">{reason}</TooltipPopup>
    </Tooltip>
  );
}

function reportFailure(result: AtomCommandResult<unknown, unknown>) {
  if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
    const error = squashAtomCommandFailure(result);
    toastManager.add({
      type: "error",
      title: m(msg("Could not update custom app")),
      description: error instanceof Error ? error.message : String(error),
    });
  }
}

function ResolveConflictsItem({
  environmentId,
  appName,
  disabled,
}: {
  environmentId: EnvironmentId;
  appName: string;
  disabled: boolean;
}) {
  const gt = useGT();
  const { handleNewThread, defaultProjectRef } = useHandleNewThread();
  const projectRef = defaultProjectRef?.environmentId === environmentId ? defaultProjectRef : null;
  return (
    <MenuItem
      disabled={disabled || !projectRef}
      title={
        !projectRef ? gt("Open a project in this environment to resolve conflicts") : undefined
      }
      onClick={() => {
        if (projectRef) {
          void handleNewThread(projectRef, {
            prompt: `Resolve the merge conflicts in my version of ${appName}, keeping my changes, then publish.`,
          });
        }
      }}
    >
      <T>Resolve conflicts with AI</T>
    </MenuItem>
  );
}

export function CustomAppMenu({
  environmentId,
  appId,
  appName,
  showRowStatus = false,
}: {
  environmentId: EnvironmentId;
  appId: string;
  appName: string;
  showRowStatus?: boolean;
}) {
  const gt = useGT();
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
  const revertMod = useAtomCommand(revertCustomAppMod);
  const canRevertMod = useAtomValue(revertCustomAppMod.permissionAtom(environmentId));
  const { handleNewThread, defaultProjectRef } = useHandleNewThread();
  const projectRef = defaultProjectRef?.environmentId === environmentId ? defaultProjectRef : null;
  const checkGithub = useAtomCommand(customAppsGithubAuth);
  const startGithubSignIn = useAtomCommand(customAppsGithubSignIn);
  const canSignIn = useAtomValue(customAppsGithubSignIn.permissionAtom(environmentId));
  const [busy, setBusy] = useState(false);
  const [open, setOpen] = useState(false);
  const [github, setGithub] = useState<CustomAppGithubAuth | null>(null);
  const [accessUnreadable, setAccessUnreadable] = useState(false);
  const hasLabsAccess = github?.labsAccess === "allowed";
  const [deviceCode, setDeviceCode] = useState<CustomAppGithubSignIn | null>(null);
  const awaitingSignIn = open && deviceCode !== null && github?.signedIn !== true;
  const refreshGithub = useEffectEvent(async () => {
    const result = await checkGithub({ environmentId, input: {} });
    if (result._tag === "Success") {
      setAccessUnreadable(result.value.labsAccess === undefined);
      setGithub(result.value);
      if (result.value.signedIn) setDeviceCode(null);
    } else {
      setGithub(null);
      setAccessUnreadable(true);
      reportFailure(result);
    }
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
  const permissionReason = gt("This connection does not have permission to change custom apps");
  const localOnlyReason = gt("Custom apps run locally on this desktop");
  const selectReason = !canSelect
    ? permissionReason
    : !allowLocal
      ? localOnlyReason
      : menu.customDisabledReason;
  const resyncReason = !canResync ? permissionReason : menu.changesDisabledReason;
  const revertReason = !canRevert ? permissionReason : menu.changesDisabledReason;

  const changeMode = async (mode: string) => {
    if (unavailable || !record || !canSelect || (mode !== "custom" && mode !== "prod")) return;
    if (mode === "custom" && (!hasLabsAccess || selectReason)) return;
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
        title: gt("Sync needs conflict resolution"),
        description: gt(
          "Conflicting files: {files}. Ask the AI to resolve them, then publish again.",
          { files: result.value.conflicts.join(", ") },
        ),
      });
    }
  };
  const reset = async () => {
    if (unavailable || revertReason) return;
    const confirmed = await requestConfirmDialog(
      gt("Revert {appName} to prod? Deletes your custom changes", { appName }),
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

  const removeMod = async (modId: string, commitSha: string) => {
    if (unavailable || !canRevertMod) return;
    const confirmed = await requestConfirmDialog(
      gt("Remove plugin {modId} from {appName}?", { modId, appName }),
      { variant: "destructive" },
    );
    if (!confirmed) return;
    setBusy(true);
    const result = await revertMod({
      environmentId,
      input: { appId, commitSha },
    });
    reportFailure(result);
    setBusy(false);
    if (result._tag === "Success" && result.value.conflicts.length > 0) {
      toastManager.add({
        type: "error",
        title: gt("Removing plugin needs conflict resolution"),
        description: gt(
          "Conflicting files: {files}. Ask the AI to resolve them, then publish again.",
          { files: result.value.conflicts.join(", ") },
        ),
      });
    }
  };

  const shareAsMod = () => {
    if (!projectRef) return;
    setOpen(false);
    void handleNewThread(projectRef, {
      fresh: true,
      prompt: customAppShareModPrompt(appName, appId),
    });
  };

  return (
    <>
      {showRowStatus && menu.rowStatus ? (
        <Badge size="sm" variant={menu.rowStatus === "Conflicts" ? "warning" : "secondary"}>
          {menu.rowStatus}
        </Badge>
      ) : null}
      <Menu
        open={open}
        onOpenChange={(next) => {
          setOpen(next);
          if (next) {
            setGithub(null);
            void refreshGithub();
          }
        }}
      >
        <MenuTrigger
          render={
            <Button
              variant="ghost"
              size="icon-xs"
              aria-label={gt("{appName} versions", { appName })}
            />
          }
        >
          <IconVersions className="size-4" />
        </MenuTrigger>
        <MenuPopup align="end">
          <MenuGroup>
            <MenuGroupLabel>
              {state.error
                ? gt("Custom version unavailable")
                : !state.isSuccess
                  ? gt("Loading custom version…")
                  : menu.status}
            </MenuGroupLabel>
            <MenuRadioGroup
              value={record?.mode ?? "prod"}
              onValueChange={(value) => void changeMode(value)}
            >
              <DisabledReason
                reason={!canSelect ? permissionReason : !record ? menu.customDisabledReason : null}
              >
                <MenuRadioItem value="prod" disabled={unavailable || !record || !canSelect}>
                  <span className="flex items-center justify-between gap-3">
                    <T>Production</T>
                    <MenuRadioItemIndicator />
                  </span>
                </MenuRadioItem>
              </DisabledReason>
              {hasLabsAccess ? (
                <DisabledReason reason={selectReason}>
                  <MenuRadioItem value="custom" disabled={unavailable || selectReason !== null}>
                    <span className="flex items-center justify-between gap-3">
                      <T>My version</T>
                      <MenuRadioItemIndicator />
                    </span>
                  </MenuRadioItem>
                </DisabledReason>
              ) : null}
            </MenuRadioGroup>
          </MenuGroup>
          <MenuSeparator />
          {github && !github.signedIn ? (
            <>
              {deviceCode ? (
                <p role="status" className="max-w-64 px-2 py-1.5 text-xs">
                  <T>
                    Enter{" "}
                    <span className="font-mono font-medium">
                      <Var>{deviceCode.code}</Var>
                    </span>{" "}
                    at <Var>{deviceCode.url.replace("https://", "")}</Var>
                  </T>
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
          {accessUnreadable ? (
            <MenuGroupLabel>{gt("Could not verify Labs repository access")}</MenuGroupLabel>
          ) : null}
          {hasLabsAccess && !record && state.isSuccess ? (
            <MenuItem disabled>
              <T>Ask the AI to change this app</T>
            </MenuItem>
          ) : null}
          {menu.showSwitchToProduction ? (
            <MenuItem disabled={unavailable || !canSelect} onClick={() => void changeMode("prod")}>
              <T>Switch to production app</T>
            </MenuItem>
          ) : null}
          {hasLabsAccess || record?.localPreview ? (
            <MenuItem
              disabled={
                unavailable || !allowLocal || (record?.localPreview ? !canStop : !canPrepare)
              }
              title={
                !allowLocal
                  ? gt("Local editing requires this desktop’s primary environment")
                  : undefined
              }
              onClick={() => void localEditing()}
            >
              {record?.localPreview ? gt("Stop local editing") : gt("Prepare local editing")}
            </MenuItem>
          ) : null}
          {hasLabsAccess && record ? (
            <>
              <MenuItem
                disabled={unavailable || !projectRef}
                title={
                  !projectRef
                    ? gt("Open a project in this environment to share a plugin")
                    : undefined
                }
                onClick={shareAsMod}
              >
                <T>Share as plugin…</T>
              </MenuItem>
              <MenuItem
                disabled={unavailable || resyncReason !== null}
                title={resyncReason ?? undefined}
                onClick={() => void sync()}
              >
                <T>Sync latest production updates</T>
              </MenuItem>
              <MenuItem
                variant="destructive"
                disabled={unavailable || revertReason !== null}
                title={revertReason ?? undefined}
                onClick={() => void reset()}
              >
                <T>Revert to prod</T>
              </MenuItem>
            </>
          ) : null}
          {hasLabsAccess && record?.installedMods && record.installedMods.length > 0 ? (
            <MenuGroup>
              <MenuSeparator />
              <MenuGroupLabel>
                <T>Installed plugins</T>
              </MenuGroupLabel>
              {record.installedMods.map((mod) => (
                <MenuItem
                  key={mod.commitSha}
                  disabled={unavailable || !canRevertMod}
                  onClick={() => void removeMod(mod.id, mod.commitSha)}
                >
                  <span className="flex w-full items-center justify-between gap-3">
                    <span className="truncate font-mono text-xs">{mod.id}</span>
                    <span className="shrink-0 text-xs text-muted-foreground">
                      <T>Remove</T>
                    </span>
                  </span>
                </MenuItem>
              ))}
            </MenuGroup>
          ) : null}
          {hasLabsAccess && menu.conflicts.length > 0 ? (
            <MenuGroup>
              <MenuSeparator />
              <MenuGroupLabel>
                <T>Conflicting files</T>
              </MenuGroupLabel>
              <ul className="max-w-72 px-2 py-1 text-xs text-muted-foreground">
                {menu.conflicts.map((path) => (
                  <li key={path} className="break-words">
                    {path}
                  </li>
                ))}
              </ul>
              <ResolveConflictsItem
                environmentId={environmentId}
                appName={appName}
                disabled={unavailable}
              />
            </MenuGroup>
          ) : null}
          {state.error ? (
            <p role="alert" className="max-w-64 px-2 py-1.5 text-xs text-destructive">
              {state.error}
            </p>
          ) : null}
        </MenuPopup>
      </Menu>
    </>
  );
}
