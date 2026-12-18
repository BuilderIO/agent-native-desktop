import { useGT, useMessages } from "gt-react";
import { MessageSquareIcon, RotateCcwIcon } from "lucide-react";
import { useState } from "react";
import { requestConfirmDialog } from "~/confirmDialog";
import { Button } from "../ui/button";
import { hostModActions, useHostMods } from "./hostMods";
import { useRouter } from "@tanstack/react-router";
import { acquire, editors, isAppInstalled } from "./library";
import { startAppInstall } from "./installChat";
import { NativeMods, type NativeMod } from "./NativeMods";
import {
  nativeExternalListing,
  nativeExternalPrepareEdit,
  nativeExternalRollbackEdit,
  type NativeExternalAppId,
  type NativeExternalAppStatus,
} from "./nativeExternalClient";
import { useSourceChat } from "./useSourceChat";

export function useNativeExternalCards(appId: string, state: NativeExternalAppStatus | null) {
  const gt = useGT();
  const resolveMessage = useMessages();
  const listing = nativeExternalListing(appId);
  const appName = listing?.name ?? appId;
  const copyById = new Map(listing?.mods.map((mod) => [mod.id, mod]) ?? []);
  const mods: NativeMod[] = (state?.mods ?? []).map((mod) => {
    const copy = copyById.get(mod.id);
    const name = copy ? resolveMessage(copy.name) : mod.name;
    const summary = copy ? resolveMessage(copy.summary) : mod.summary;
    const toggleTabs = appId === "ghostty" && mod.id === "toggle-tabs";
    const ghosttySuggest = appId === "ghostty" && mod.id === "natural-language-terminal";
    const ghosttyFix = appId === "ghostty" && mod.id === "fix-this-error";
    const activeStatus = toggleTabs
      ? gt("Press ⌘B in Ghostty to switch between your last two tabs.")
      : ghosttySuggest
        ? gt("Press ⌘I in Ghostty to open the floating command overlay.")
        : ghosttyFix
          ? gt("Select an error and press ⇧⌘I in Ghostty to open the floating fix overlay.")
          : gt("Active in your isolated {name} profile.", {
              name: appName,
            });
    return {
      id: mod.id,
      name,
      summary,
      installed: mod.enabled,
      requiresApp: !state?.installed ? appName : undefined,
      status: !mod.enabled || !state?.running ? undefined : activeStatus,
      unavailable: !state?.supported
        ? gt("Requires Agent-Native on an Apple silicon Mac.")
        : undefined,
      ...hostModActions(appId, mod.id),
    };
  });

  return mods;
}

export function NativeExternalDetailMods({
  appId,
  appName,
}: {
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
    if (!state?.installed) {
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
              : gt("Could not start prompt editing for {name}.", { name: appName }),
          );
        },
      )
      .finally(() => {
        setBusyEdit(null);
      });
  }

  function rollbackPromptEdits() {
    if (busyEdit) return;
    setBusyEdit("rollback");
    setError("");
    setNotice("");
    void Promise.resolve(
      requestConfirmDialog(
        gt("Restore your previous isolated {name} profile files? Starter mods stay as toggled.", {
          name: appName,
        }),
      ),
    )
      .then((confirmed) => {
        if (confirmed !== true) return;
        return nativeExternalRollbackEdit(appId).then((next) => {
          setState(next);
          setNotice(gt("Restored previous {name} profile files.", { name: appName }));
        });
      })
      .then(
        () => undefined,
        (cause: unknown) => {
          setError(
            cause instanceof Error
              ? cause.message
              : gt("Could not restore {name} profile files.", { name: appName }),
          );
        },
      )
      .finally(() => {
        setBusyEdit(null);
      });
  }

  return (
    <div className="space-y-4">
      {state?.editableWorkspace && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border p-4">
          <div className="min-w-0 flex-1 space-y-1">
            <h2 className="text-sm font-semibold">{gt("Customize with a prompt")}</h2>
            <p className="text-xs text-muted-foreground">
              {gt(
                "Open an agent chat scoped only to Agent-Native's isolated {name} profile. Your personal {name} install and global settings are never modified.",
                { name: appName },
              )}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button
              size="sm"
              variant="outline"
              disabled={!state?.supported || !!busyEdit}
              onClick={customizeWithPrompt}
            >
              <MessageSquareIcon className="size-3.5" />
              {busyEdit === "edit" ? gt("Opening chat…") : gt("Customize with a prompt")}
            </Button>
            {state?.canRollbackEdit ? (
              <Button size="sm" variant="ghost" disabled={!!busyEdit} onClick={rollbackPromptEdits}>
                <RotateCcwIcon className="size-3.5" />
                {busyEdit === "rollback" ? gt("Restoring…") : gt("Undo prompt edits")}
              </Button>
            ) : null}
          </div>
        </div>
      )}
      {notice ? (
        <p role="status" className="text-xs text-muted-foreground">
          {notice}
        </p>
      ) : null}
      <NativeMods
        appId={appId}
        mods={mods}
        busy={!!busyEdit}
        error={error || readError || undefined}
      />
    </div>
  );
}
