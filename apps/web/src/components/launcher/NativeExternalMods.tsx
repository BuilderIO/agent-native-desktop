import { useGT, useMessages } from "gt-react";
import { MessageSquareIcon, RotateCcwIcon } from "lucide-react";
import { useEffect, useState } from "react";
import { requestConfirmDialog } from "~/confirmDialog";
import { Button } from "../ui/button";
import { rememberNativeInstall } from "./library";
import { NativeMods, type NativeMod } from "./NativeMods";
import {
  nativeExternalInstall,
  nativeExternalListing,
  nativeExternalPrepareEdit,
  nativeExternalRollbackEdit,
  nativeExternalSetMod,
  nativeExternalStatus,
  type NativeExternalAppId,
  type NativeExternalAppStatus,
} from "./nativeExternalClient";
import { useSourceChat } from "./useSourceChat";

export function NativeExternalDetailMods({
  appId,
  appName,
}: {
  readonly appId: NativeExternalAppId;
  readonly appName: string;
}) {
  const gt = useGT();
  const resolveMessage = useMessages();
  const openPromptChat = useSourceChat(true);
  const [state, setState] = useState<NativeExternalAppStatus | null>(null);
  const [busyEdit, setBusyEdit] = useState<"edit" | "rollback" | null>(null);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const listing = nativeExternalListing(appId);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Read native external app installation and mod state on mount.
  useEffect(() => {
    let live = true;
    void nativeExternalStatus(appId).then(
      (next) => {
        if (live) setState(next);
      },
      (cause: unknown) => {
        if (live) {
          setError(
            cause instanceof Error
              ? cause.message
              : gt("Could not read {name} status.", { name: appName }),
          );
        }
      },
    );
    return () => {
      live = false;
    };
  }, [appId, appName, gt]);

  async function ensureInstalled(): Promise<NativeExternalAppStatus> {
    let current = state;
    if (!current?.installed) {
      current = await nativeExternalInstall(appId);
      setState(current);
      if (!current.installed) {
        throw new Error(gt("Could not install {name}. Try again.", { name: appName }));
      }
      rememberNativeInstall(appId, current.version ?? listing?.version ?? current.pinnedVersion);
    }
    return current;
  }

  async function toggle(modId: string, enabled: boolean, signal?: AbortSignal) {
    if (enabled) await ensureInstalled();
    signal?.throwIfAborted();
    setState(await nativeExternalSetMod(appId, modId, enabled));
  }

  function customizeWithPrompt() {
    if (busyEdit) return;
    setBusyEdit("edit");
    setError("");
    setNotice("");
    void ensureInstalled()
      .then(() => nativeExternalPrepareEdit(appId))
      .then((session) => {
        setState(session.status);
        return openPromptChat(session.workspace, session.prompt);
      })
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

  const copyById = new Map(listing?.mods.map((mod) => [mod.id, mod]) ?? []);
  const mods: NativeMod[] = (state?.mods ?? []).map((mod) => {
    const copy = copyById.get(mod.id);
    const name = copy ? resolveMessage(copy.name) : mod.name;
    const summary = copy ? resolveMessage(copy.summary) : mod.summary;
    const toggleTabs = appId === "ghostty" && mod.id === "toggle-tabs";
    const ghosttySuggest = appId === "ghostty" && mod.id === "natural-language-terminal";
    const ghosttyFix = appId === "ghostty" && mod.id === "fix-this-error";
    const consent = toggleTabs
      ? gt(
          "Allow Agent Native to use macOS Accessibility to recognize ⌘B and switch tabs in your isolated Ghostty window? It never reads terminal contents.",
        )
      : ghosttySuggest
        ? gt(
            "Allow Agent Native to use macOS Accessibility to recognize ⌘I and paste suggested commands into your isolated Ghostty window? Commands never auto-run.",
          )
        : ghosttyFix
          ? gt(
              "Allow Agent Native to use macOS Accessibility to recognize ⇧⌘I, read your selected error, and paste fix commands into your isolated Ghostty window? Commands never auto-run.",
            )
          : undefined;
    const activeStatus = toggleTabs
      ? gt("Press ⌘B in Ghostty to switch between your last two tabs.")
      : ghosttySuggest
        ? gt("Press ⌘I in Ghostty to open the floating command overlay.")
        : ghosttyFix
          ? gt("Select an error and press ⇧⌘I in Ghostty to open the floating fix overlay.")
          : gt("Active in your isolated {name} profile. Reopen {name} to apply.", {
              name: appName,
            });
    return {
      id: mod.id,
      name,
      summary,
      installed: mod.enabled,
      requiresApp: !state?.installed ? appName : undefined,
      consent,
      status: !mod.enabled ? undefined : activeStatus,
      unavailable: !state?.supported
        ? gt("Requires Agent-Native on an Apple silicon Mac.")
        : undefined,
      abortable: true,
      get: (signal) => toggle(mod.id, true, signal),
      remove: () => toggle(mod.id, false),
    };
  });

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
      <NativeMods appId={appId} mods={mods} busy={!!busyEdit} error={error || undefined} />
    </div>
  );
}
