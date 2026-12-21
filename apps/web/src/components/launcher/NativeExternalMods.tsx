import { createPortal } from "react-dom";
import { useGT } from "gt-react";
import { MessageSquareIcon } from "lucide-react";
import { useState } from "react";
import { NativeRollback } from "./NativeRollback";
import { Button } from "../ui/button";
import { useHostMods } from "./hostMods";
import { useRouter } from "@tanstack/react-router";
import { acquire, editors, isAppInstalled } from "./library";
import { connectForCustomization } from "./installSession";
import { startAppInstall } from "./installChat";
import { NativeMods } from "./NativeMods";
import { nativeExternalPrepareEdit, type NativeExternalAppId } from "./nativeExternalClient";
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
  const openPromptChat = useSourceChat(true);
  const { status, setStatus: setState, error: readError } = useHostMods(appId);
  const state = status && "installed" in status ? status : null;
  const [busyEdit, setBusyEdit] = useState<"edit" | "rollback" | null>(null);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const mods = useNativeExternalCards(appId, state);

  const router = useRouter();
  async function prepareCustomization() {
    let visible: (() => boolean) | undefined;
    if (state?.installed) {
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
    if (visible && !visible()) return;
    setState(session.status);
    if (visible) await openPromptChat(session.workspace, session.prompt, visible);
    else await openPromptChat(session.workspace, session.prompt);
  }

  function customizeWithPrompt() {
    if (busyEdit) return;
    setBusyEdit("edit");
    setError("");
    setNotice("");
    void prepareCustomization()
      .then(
        () => undefined,
        (cause: unknown) => {
          setError(
            cause instanceof Error
              ? cause.message
              : gt`Could not start prompt editing for ${{ name: appName }}.`,
          );
        },
      )
      .finally(() => {
        setBusyEdit(null);
      });
  }

  const customize = (
    <Button
      size="sm"
      variant="ghost-muted"
      disabled={!state?.supported || !!busyEdit}
      onClick={customizeWithPrompt}
    >
      <MessageSquareIcon className="size-3.5" />
      {busyEdit === "edit"
        ? gt`Opening chat…`
        : customizeSlot
          ? gt`Customize`
          : gt`Customize with a prompt`}
    </Button>
  );
  return (
    <div className="space-y-4">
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
