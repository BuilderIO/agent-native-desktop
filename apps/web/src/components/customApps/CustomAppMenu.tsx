import type { ShellAppEntry } from "@agent-native/shell";
import { useAtomValue } from "@effect/atom-react";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
  type AtomCommandResult,
} from "@t3tools/client-runtime/state/runtime";
import {
  customAppUsesLabs,
  DESKTOP_APP_ACTIVATION_PROTOCOL_VERSION,
  DesktopAppActivationPlatform,
  type CustomAppGithubAuth,
  type CustomAppGithubSignIn,
  type EnvironmentId,
} from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import { msg, T, useGT, Var } from "gt-react";
import { useEffect, useEffectEvent, useState, type ReactNode } from "react";

import {
  MenuSub,
  MenuSubTrigger,
  MenuSubPopup,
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
import { usePrimarySettings } from "~/hooks/useSettings";
import { useHandleNewThread, useNewThreadHandler } from "~/hooks/useHandleNewThread";
import { useOpenLocalWorkspace } from "~/hooks/useOpenLocalWorkspace";
import { m } from "~/i18n/messages";
import { cn, randomUUID } from "~/lib/utils";
import { ensureLocalApi } from "~/localApi";
import { useEnvironmentHttpBaseUrl, usePrimaryEnvironmentId } from "~/state/environments";
import { useEnvironmentQuery } from "~/state/query";
import { useAtomCommand } from "~/state/use-atom-command";

import {
  customAppMenuState,
  customAppRecordId,
  editWithAgentAvailable,
  editWithAgentDraft,
  installedModLabel,
  isPersonalMod,
  localPreviewAvailable,
  saveAsModAvailable,
} from "./customApp.logic";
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
import { ModTransferItem } from "./ModTransfer";
import { SaveAsModItem } from "./SaveAsModItem";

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

const isPlatform = Schema.is(DesktopAppActivationPlatform);

/** Opens a chat on the app's own source, optionally with a request already written. */
export function useCustomAppAgentChat(environmentId: EnvironmentId) {
  const gt = useGT();
  const prepare = useAtomCommand(prepareCustomApp);
  const canPrepare = useAtomValue(prepareCustomApp.permissionAtom(environmentId));
  const workspace = useOpenLocalWorkspace();
  const newThread = useNewThreadHandler();
  const reason = !canPrepare
    ? gt("This connection does not have permission to change custom apps")
    : !workspace.ready
      ? gt("This computer's server is not connected yet")
      : null;
  const open = async (appId: string, appName: string, request = "") => {
    const platform = window.desktopBridge?.getClientPlatform();
    if (reason || !isPlatform(platform)) return;
    // Prepare is idempotent: it returns the existing fork, so the draft binds to this exact app.
    const prepared = await prepare({ environmentId, input: { appId } });
    if (prepared._tag !== "Success") return reportFailure(prepared);
    const draft = editWithAgentDraft(appName, prepared.value.appPath);
    const response = await workspace.open(
      {
        version: DESKTOP_APP_ACTIVATION_PROTOCOL_VERSION,
        requestId: randomUUID(),
        type: "open-workspace",
        workspaceRoot: prepared.value.path,
        platform,
      },
      (projectRef) => newThread(projectRef, { ...draft, prompt: draft.prompt + request }),
    );
    if (!response.ok) {
      toastManager.add({
        type: "error",
        title: m(msg("Could not open the editing chat")),
        description: response.message,
      });
    }
  };
  return { reason, open };
}

function EditWithAgentItem({
  environmentId,
  appId,
  appName,
  disabled,
  onBusy,
}: {
  environmentId: EnvironmentId;
  appId: string;
  appName: string;
  disabled: boolean;
  onBusy: (busy: boolean) => void;
}) {
  const { reason, open } = useCustomAppAgentChat(environmentId);
  const edit = () => {
    if (disabled || reason) return;
    onBusy(true);
    void open(appId, appName).finally(() => onBusy(false));
  };
  return (
    <MenuItem disabled={disabled || reason !== null} title={reason ?? undefined} onClick={edit}>
      <T>Edit with agent</T>
    </MenuItem>
  );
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
  entry,
}: {
  environmentId: EnvironmentId | null;
  entry: ShellAppEntry | undefined;
}) {
  const appId = entry && customAppRecordId(entry);
  const enabled = usePrimarySettings((settings) => settings.localAppEditingEnabled);
  const primaryId = usePrimaryEnvironmentId();
  const localConnection = localPreviewAvailable(useEnvironmentHttpBaseUrl(environmentId));
  return isElectron &&
    enabled &&
    environmentId &&
    primaryId === environmentId &&
    localConnection &&
    entry &&
    appId ? (
    <CustomAppVersionSubmenu
      key={`${environmentId}:${appId}`}
      environmentId={environmentId}
      appId={appId}
      appName={entry.displayName}
    />
  ) : null;
}

function CustomAppVersionSubmenu({
  environmentId,
  appId,
  appName,
}: {
  environmentId: EnvironmentId;
  appId: string;
  appName: string;
}) {
  const gt = useGT();
  const state = useEnvironmentQuery(customAppsState({ environmentId, input: {} }));
  const record = state.data?.apps[appId];
  const menu = customAppMenuState(record);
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
  const checkGithub = useAtomCommand(customAppsGithubAuth);
  const startGithubSignIn = useAtomCommand(customAppsGithubSignIn);
  const canSignIn = useAtomValue(customAppsGithubSignIn.permissionAtom(environmentId));
  const [busy, setBusy] = useState(false);
  const [open, setOpen] = useState(false);
  const [github, setGithub] = useState<CustomAppGithubAuth | null>(null);
  const [accessUnreadable, setAccessUnreadable] = useState(false);
  // Public apps are open to everyone, so only Labs apps wait on a sign-in and an access check.
  const usesLabs = customAppUsesLabs(appId, record);
  const hasAccess = !usesLabs || github?.labsAccess === "allowed";
  const canTransferMods = saveAsModAvailable(appId, record, hasAccess);
  const [deviceCode, setDeviceCode] = useState<CustomAppGithubSignIn | null>(null);
  const awaitingSignIn = open && deviceCode !== null && github?.signedIn !== true;
  const refreshGithub = useEffectEvent(async () => {
    if (!usesLabs) return;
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
  const selectReason = !canSelect ? permissionReason : menu.customDisabledReason;
  const resyncReason = !canResync ? permissionReason : menu.changesDisabledReason;
  const revertReason = !canRevert ? permissionReason : menu.changesDisabledReason;

  const changeMode = async (mode: string) => {
    if (unavailable || !record || !canSelect || (mode !== "custom" && mode !== "prod")) return;
    if (mode === "custom" && (!hasAccess || selectReason)) return;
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

  const removeMod = async (label: string, commitSha: string) => {
    if (unavailable || !canRevertMod) return;
    const confirmed = await requestConfirmDialog(
      gt("Remove plugin {modId} from {appName}?", { modId: label, appName }),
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

  return (
    <MenuSub
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (next) {
          setGithub(null);
          void refreshGithub();
        }
      }}
    >
      <MenuSubTrigger>
        <T>Custom versions</T>
      </MenuSubTrigger>
      <MenuSubPopup>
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
            {hasAccess ? (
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
        {usesLabs && github && !github.signedIn ? (
          <>
            <p className="max-w-64 px-2 py-1.5 text-xs text-muted-foreground">
              <T>Sign in to GitHub to customize this app's code and install mods.</T>
            </p>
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
              <T>Sign in with GitHub</T>
            </MenuItem>
            <MenuSeparator />
          </>
        ) : null}
        {github?.signedIn && github.labsAccess === "denied" ? (
          <>
            <div role="status" className="max-w-64 space-y-1 px-2 py-1.5 text-xs">
              <p className="font-medium text-foreground">
                <T>You can't customize this app</T>
              </p>
              <p className="text-muted-foreground">
                <T>
                  You don't have access to the private repository for this app, so you can't
                  customize its code or install mods.
                </T>
              </p>
              <p className="text-muted-foreground">
                <T>
                  If you're on the Builder team, check your GitHub org / SSO authorization and
                  retry.
                </T>
              </p>
            </div>
            <MenuItem closeOnClick={false} onClick={() => void refreshGithub()}>
              <T>Check access</T>
            </MenuItem>
            <MenuSeparator />
          </>
        ) : null}
        {accessUnreadable ? (
          <MenuGroup>
            <MenuGroupLabel>{gt("Could not verify app repository access")}</MenuGroupLabel>
          </MenuGroup>
        ) : null}
        {hasAccess && !record && state.isSuccess ? (
          <MenuItem disabled>
            <T>Ask the AI to change this app</T>
          </MenuItem>
        ) : null}
        {menu.showSwitchToProduction ? (
          <MenuItem disabled={unavailable || !canSelect} onClick={() => void changeMode("prod")}>
            <T>Switch to production app</T>
          </MenuItem>
        ) : null}
        {hasAccess || record?.localPreview ? (
          <MenuItem
            disabled={unavailable || (record?.localPreview ? !canStop : !canPrepare)}
            onClick={() => void localEditing()}
          >
            {record?.localPreview ? gt("Stop local editing") : gt("Prepare local editing")}
          </MenuItem>
        ) : null}
        {editWithAgentAvailable(appId, record, hasAccess) ? (
          <EditWithAgentItem
            environmentId={environmentId}
            appId={appId}
            appName={appName}
            disabled={unavailable}
            onBusy={setBusy}
          />
        ) : null}
        {canTransferMods ? (
          <>
            <SaveAsModItem
              key={appId}
              environmentId={environmentId}
              appId={appId}
              disabled={unavailable}
              appName={appName}
            />
            <ModTransferItem
              environmentId={environmentId}
              appId={appId}
              appName={appName}
              disabled={unavailable}
            />
          </>
        ) : null}
        {hasAccess && record ? (
          <>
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
        {hasAccess && record?.installedMods && record.installedMods.length > 0 ? (
          <MenuGroup>
            <MenuSeparator />
            <MenuGroupLabel>
              <T>Installed plugins</T>
            </MenuGroupLabel>
            {record.installedMods.map((mod) => {
              const label = installedModLabel(appId, mod);
              const remove = () => void removeMod(label, mod.commitSha);
              if (canTransferMods && isPersonalMod(mod)) {
                return (
                  <MenuSub key={mod.commitSha}>
                    <MenuSubTrigger disabled={unavailable}>
                      <span className="truncate text-xs">{label}</span>
                    </MenuSubTrigger>
                    <MenuSubPopup>
                      <ModTransferItem
                        environmentId={environmentId}
                        appId={appId}
                        appName={appName}
                        commitSha={mod.commitSha}
                        modName={label}
                        disabled={unavailable}
                      />
                      <MenuItem disabled={unavailable || !canRevertMod} onClick={remove}>
                        <T>Remove</T>
                      </MenuItem>
                    </MenuSubPopup>
                  </MenuSub>
                );
              }
              return (
                <MenuItem
                  key={mod.commitSha}
                  disabled={unavailable || !canRevertMod}
                  onClick={remove}
                >
                  <span className="flex w-full items-center justify-between gap-3">
                    <span className={cn("truncate text-xs", !isPersonalMod(mod) && "font-mono")}>
                      {label}
                    </span>
                    <span className="shrink-0 text-xs text-muted-foreground">
                      <T>Remove</T>
                    </span>
                  </span>
                </MenuItem>
              );
            })}
          </MenuGroup>
        ) : null}
        {hasAccess && menu.conflicts.length > 0 ? (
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
      </MenuSubPopup>
    </MenuSub>
  );
}
