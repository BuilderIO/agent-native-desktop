import { requestConfirmDialog } from "~/confirmDialog";
import { createPortal } from "react-dom";
import { useGT } from "gt-react";
import { MessageSquareIcon } from "lucide-react";
import { CustomizationPrompt } from "./SetupComposer";
import type { SetupSubmission } from "./useSourceChat";
import { useState } from "react";
import { NativeRollback } from "./NativeRollback";
import { Button } from "../ui/button";
import { useHostMods } from "./hostMods";
import { useRouter } from "@tanstack/react-router";
import {
  formatLauncherError,
  nativeInstallRefusal,
  nativeInstallRefusalMessage,
} from "./launcherError";
import {
  rememberNativeInstall,
  acquire,
  activeEditor,
  editors,
  isAppInstalled,
  setEditor,
} from "./library";
import { connectForCustomization } from "./installSession";
import { startAppInstall } from "./installChat";
import { MeetingControls } from "./MeetingControls";
import { NativeMods } from "./NativeMods";
import {
  nativeExternalPrepareEdit,
  nativeExternalStatus,
  updateCompositor,
  type NativeExternalAppId,
  type NativeExternalAppStatus,
} from "./nativeExternalClient";
import { useNativeExternalCards } from "./useNativeExternalCards";
import { useSourceChat } from "./useSourceChat";

export function NativeExternalDetailMods({
  appId,
  appName,
  customizeSlot,
}: {
  readonly customizeSlot?: HTMLSpanElement | null | undefined;
  readonly appId: NativeExternalAppId;
  readonly appName: string;
}) {
  const gt = useGT();
  const { status, setStatus: setState, error: readError } = useHostMods(appId);
  const state = status && "installed" in status ? status : null;
  const [busyEdit, setBusyEdit] = useState<"edit" | "rollback" | "update" | null>(null);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const mods = useNativeExternalCards(appId, state);

  function refreshCompositor(next: NativeExternalAppStatus) {
    setState(next);
    if (next.installed && next.verified && next.version)
      rememberNativeInstall("compositor", next.version);
  }

  const customize = state?.editableWorkspace && (
    <NativeCustomizeButton
      state={state}
      appName={appName}
      mode={customizeSlot ? "compact" : "detail"}
      disabled={!!busyEdit}
      onBusyChange={(busy) => {
        setBusyEdit(busy ? "edit" : null);
        if (busy) {
          setError("");
          setNotice("");
        }
      }}
      onStatus={setState}
      onError={setError}
    />
  );
  return (
    <div className="space-y-4">
      {appId === "meetily" && state?.installed && state.verified && state.source === "managed" && (
        <MeetingControls />
      )}
      {appId === "compositor" &&
        state?.installed &&
        state.verified &&
        state.source === "managed" &&
        state.version === "1.9.5" &&
        state.pinnedVersion === "2.2.1" && (
          <Button
            size="sm"
            disabled={!!busyEdit}
            onClick={async () => {
              setBusyEdit("update");
              setError("");
              setNotice("");
              try {
                if (
                  await requestConfirmDialog(
                    gt`Quit Compositor and keep a copy of your project before updating. Compositor 1.9.5 cannot open projects saved in 2.2.1.`,
                    { confirmLabel: gt`Update to 2.2.1` },
                  )
                ) {
                  refreshCompositor(await updateCompositor());
                  setNotice(gt`Compositor updated to 2.2.1.`);
                }
              } catch (cause) {
                const detail = formatLauncherError(cause, "");
                const refusal = nativeInstallRefusal("compositor", detail);
                setNotice(
                  refusal
                    ? nativeInstallRefusalMessage(refusal)
                    : /Quit .*Compositor/i.test(detail)
                      ? gt`Quit Compositor before updating.`
                      : /offline|network|fetch failed|download returned HTTP|timed out|ENOTFOUND|ERR_INTERNET_DISCONNECTED/i.test(
                            detail,
                          )
                        ? gt`Could not download Compositor. Check your connection and try again.`
                        : /Compositor changed/i.test(detail)
                          ? gt`Compositor changed. Reopen the Store to check the installed version.`
                          : gt`Could not verify or install the Compositor update.`,
                );
                await nativeExternalStatus("compositor")
                  .then(refreshCompositor)
                  .catch(() => {});
              }
              setBusyEdit(null);
            }}
          >
            {busyEdit === "update" ? gt`Updating…` : gt`Update to 2.2.1`}
          </Button>
        )}
      <NativeMods
        appId={appId}
        mods={mods}
        busy={!!busyEdit}
        error={error || readError || undefined}
      />
      {state?.editableWorkspace && (
        <div className="flex flex-wrap items-center gap-2 border-t pt-3">
          {customizeSlot ? createPortal(customize, customizeSlot) : customize}
          <NativeRollback
            appId={appId}
            state={state}
            disabled={!!busyEdit}
            onBusyChange={(busy) => {
              setBusyEdit(busy ? "rollback" : null);
              if (busy) {
                setNotice("");
                setError("");
              }
            }}
            onStatus={setState}
            onRestored={() => {
              setNotice(gt`Restored previous ${{ name: appName }} profile files.`);
            }}
          />
        </div>
      )}
      {notice ? (
        <p role="status" className="text-xs text-muted-foreground">
          {notice}
        </p>
      ) : null}
    </div>
  );
}

export function NativeCustomizeButton({
  state,
  appName,
  mode,
  disabled,
  onBusyChange,
  onStatus,
  onError,
}: {
  state: NativeExternalAppStatus;
  appName: string;
  mode: "compact" | "detail" | "build";
  disabled: boolean;
  onBusyChange: (busy: boolean) => void;
  onStatus: (status: NativeExternalAppStatus) => void;
  onError: (message: string) => void;
}) {
  const gt = useGT();
  const appId = state.id;
  const build = mode === "build";

  const openPromptChat = useSourceChat(true);
  const [busy, setBusy] = useState(false);
  const router = useRouter();
  async function prepareCustomization(idea?: SetupSubmission) {
    if (build && (!state.installed || activeEditor() !== appId)) return;
    const origin = router?.state.location.href;
    let visible: (() => boolean) | undefined;
    if (state.installed) {
      const location = router.state.location.href;
      if (
        !(await connectForCustomization(appId, appName)) ||
        router.state.location.href !== location
      )
        return;
    } else {
      const app = editors.find((entry) => entry.id === appId);
      if (!app) return;
      const location = router?.state.location;
      const current = () => router?.state.location === location;
      const install = startAppInstall(appId, current, { router });
      if (
        (await acquire(app, { current, install })) ||
        !isAppInstalled(appId) ||
        !install.current()
      )
        return;
      visible = install.current;
    }
    const session = await nativeExternalPrepareEdit(appId);
    if (
      (visible && !visible()) ||
      (build && (activeEditor() !== appId || router.state.location.href !== origin))
    )
      return;
    onStatus(session.status);
    if (visible) await openPromptChat(session.workspace, session.prompt, visible);
    else if (idea) await openPromptChat(session.workspace, session.prompt, undefined, idea);
    else await openPromptChat(session.workspace, session.prompt);
    if (build && !idea && activeEditor() === appId) {
      setEditor(appId, true, { source: session.workspace });
    }
  }

  function customizeWithPrompt(idea?: SetupSubmission) {
    if (busy || disabled) return;
    setBusy(true);
    onBusyChange(true);
    void prepareCustomization(idea)
      .then(
        () => undefined,
        (cause: unknown) => {
          onError(
            cause instanceof Error
              ? cause.message
              : gt`Could not start prompt editing for ${{ name: appName }}.`,
          );
        },
      )
      .finally(() => {
        setBusy(false);
        onBusyChange(false);
      });
  }

  if (build)
    return (
      <CustomizationPrompt
        appId={appId}
        disabled={disabled || !state.supported}
        busy={busy}
        onContinue={customizeWithPrompt}
      />
    );
  return (
    <Button
      size="sm"
      variant="ghost-muted"
      disabled={!state.supported || disabled || busy}
      onClick={() => customizeWithPrompt()}
    >
      <MessageSquareIcon className="size-3.5" />
      {busy ? gt`Opening chat…` : mode === "compact" ? gt`Customize` : gt`Customize with a prompt`}
    </Button>
  );
}
