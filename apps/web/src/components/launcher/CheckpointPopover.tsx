import type { ShellAppEntry } from "@agent-native/shell";
import type { ArtcraftApp } from "@agent-native/shell/artcraftCatalog";
import { isSourceEditableEditor } from "@agent-native/shell/editorSources";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { useGT, useMessages } from "gt-react";
import { EyeIcon, HistoryIcon, PlusIcon, Undo2Icon } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { customAppRecordId } from "~/components/customApps/customApp.logic";
import { useCustomAppAgentChat } from "~/components/customApps/CustomAppMenu";
import {
  customAppCheckpoints,
  customAppsState,
  publishCustomApp,
  restoreCustomAppCheckpoint,
} from "~/components/customApps/customAppsState";
import { isElectron } from "~/env";
import { usePrimarySettings } from "~/hooks/useSettings";
import { cn, randomUUID } from "~/lib/utils";
import { usePrimaryEnvironmentId } from "~/state/environments";
import { useStableCallback } from "~/hooks/useStableCallback";
import { useEnvironmentQuery } from "~/state/query";
import { useAtomCommand } from "~/state/use-atom-command";
import { formatRelativeTimeLabel } from "@t3tools/client-runtime/relative-time";
import { Button } from "../ui/button";
import { MenuItem } from "../ui/menu";
import { Popover, PopoverPopup } from "../ui/popover";
import { mailCraftBlocked, mailCraftQuitMessage } from "./launcherError";
import { toastManager } from "../ui/toast";
import { switchEdition } from "./editionSwitch";
import { isAppTab, noteModChanges, setEditor } from "./library";
import { hasSource, hasT3, source } from "./sourceClient";
import type { HistorySlot } from "./historySlot";
import { PublishMod } from "./PublishMod";
import { restoreReport, useRestoreRecovery } from "./RestoreRecovery";
import { useSourceChat } from "./useSourceChat";

export type CheckpointEntry = {
  readonly id: string;
  readonly title: string;
  readonly restoredFrom?: string | undefined;
  /** Seconds since the epoch. */
  readonly at?: number;
  readonly current: boolean;
};
export type CheckpointList = {
  publication?: { id: string; digest: string };
  readonly checkpoints: readonly CheckpointEntry[];
  dirty: boolean;
};

/** One app's version history. Every action is forward-only: a restore can itself be restored. */
export type CheckpointHistory = {
  readonly load: () => Promise<CheckpointList>;
  readonly save: () => Promise<string>;
  readonly restore: (
    id: string,
  ) => Promise<
    | "conflict"
    | "blocked"
    | "unverified"
    | "offline"
    | "declined"
    | { currentId?: string; blockedBeforeOpen?: boolean }
  >;
  readonly restored?: (blank?: boolean) => void;
  readonly ask: (request: string) => Promise<void>;
};

/** Compares the app's original build with the user's version, without rebuilding either. */
function useOriginalEdition(appId: string, appName: string, enabled: boolean) {
  const gt = useGT();
  const [view, setView] = useState({ available: false, viewing: false, busy: false });
  const read = useStableCallback(async () => {
    if (!enabled) return;
    const reply = await source({ action: "editorStatus", id: appId }).catch(() => null);
    if (reply)
      setView((current) => ({
        ...current,
        available: reply.canViewOriginal === true,
        viewing: reply.viewingOriginal === true,
      }));
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the main process owns which edition is shown; a kept edit returns to the user's version
  useEffect(() => {
    void read();
    const refresh = () => void read();
    window.addEventListener("launcher-source-updated", refresh);
    return () => window.removeEventListener("launcher-source-updated", refresh);
  }, [read]);
  // Null once this menu is gone, so a switch confirmed for an app no longer shown is dropped.
  const shown = useRef<string | null>(appId);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- tells a pending confirm, outside React, which app this mounted menu still shows
  useEffect(() => {
    shown.current = appId;
    return () => {
      shown.current = null;
    };
  }, [appId]);
  async function toggle() {
    const id = appId;
    const enabled = !view.viewing;
    setView((current) => ({ ...current, busy: true }));
    try {
      const reply = await switchEdition(id, appName, enabled, () => shown.current === id);
      if (!reply) {
        setView((current) => ({ ...current, busy: false }));
        void read();
        return;
      }
      setView({
        available: reply.canViewOriginal === true,
        viewing: reply.viewingOriginal === true,
        busy: false,
      });
      // The main process reloads editor frames. An app tab keeps the version it opened with.
      if (isAppTab(id) && (reply.viewingOriginal === true) === enabled)
        window.dispatchEvent(new CustomEvent("launcher-edition-switched", { detail: id }));
    } catch {
      setView((current) => ({ ...current, busy: false }));
      toastManager.add({ type: "error", title: gt`Could not switch versions.` });
    }
  }
  const item = view.available ? (
    <MenuItem disabled={view.busy} onClick={() => void toggle()}>
      {view.viewing ? <Undo2Icon /> : <EyeIcon />}
      {view.viewing ? gt`Back to my version` : gt`View original`}
    </MenuItem>
  ) : null;
  return { item, viewing: view.available && view.viewing, refresh: () => void read() };
}

/** Owns one app's History popover and hands its menu item to the `...` menu that hosts it. */
export function CheckpointHistoryHost({
  history,
  appId,
  appName,
  children,
}: {
  readonly history: CheckpointHistory;
  readonly appId: string;
  readonly appName: string;
  readonly children: (slot: HistorySlot) => ReactNode;
}) {
  const gt = useGT();
  const m = useMessages();
  const [trigger, anchor] = useState<HTMLButtonElement | null>(null);
  const [open, setOpen] = useState(false);
  const [list, setList] = useState<CheckpointList | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [stale, setStale] = useState(false);
  const [failure, setFailure] = useState("");
  const { chat, recover, linked } = useRestoreRecovery({ appId, modId: "checkpoint-history" });
  const disabled = busy !== null || stale || list === null;

  async function refresh(action: "read" | "save" | CheckpointEntry) {
    if (busy !== null) return;
    const entry = typeof action === "string" ? undefined : action;
    setBusy(entry?.id ?? (action === "save" ? "save" : "read"));
    setFailure("");
    let receipt: Awaited<ReturnType<CheckpointHistory["restore"]>> | undefined;
    let saved: string | undefined;
    if (entry) {
      receipt = await history.restore(entry.id).catch((error: unknown) => {
        if (!mailCraftBlocked(appId, error)) return;
        setFailure(mailCraftQuitMessage());
        return "declined" as const;
      });
      if (receipt === "unverified" || receipt === "offline") {
        setFailure(
          receipt === "unverified"
            ? gt`This older version contains a mod whose source couldn’t be verified. Your current version is unchanged.`
            : gt`Couldn’t check for blocked mods. Check your connection and try again. Your current version is unchanged.`,
        );
        setBusy(null);
        return;
      }
      if (receipt === "declined" || receipt === "blocked") {
        if (receipt === "blocked")
          setFailure(gt`This version contains a blocked mod. Your current version is unchanged.`);
        setBusy(null);
        return;
      }
    } else if (action === "save") {
      saved = await history.save().catch(() => undefined);
    }
    const verified = (next: CheckpointList) => {
      if (action === "read") return true;
      if (action === "save") return !!saved && next.checkpoints.some((item) => item.id === saved);
      if (typeof receipt !== "object" || next.dirty) return false;
      const current = next.checkpoints.find((item) => item.current);
      return (
        !!current &&
        (receipt.currentId
          ? current.id === receipt.currentId
          : current.id === action.id || current.restoredFrom === action.id)
      );
    };
    let next = await history.load().catch(() => undefined);
    // Reopening a still-unreadable history must not replace its recovery conversation.
    const reopening = action === "read" && linked;
    if (!next && reopening) next = await history.load().catch(() => undefined);
    if (!next || !verified(next)) {
      if (next) setList(next);
      const conflict = receipt === "conflict";
      const message =
        conflict && entry
          ? gt`${{ title: entry.title }} no longer fits the current version of ${{ appName }}.`
          : action === "read"
            ? gt`Could not refresh history.`
            : action === "save"
              ? gt`Could not verify the checkpoint.`
              : gt`Could not verify the restored version.`;
      setFailure(message);
      const recovered = reopening
        ? undefined
        : await recover(
            conflict
              ? gt`Check a version conflict`
              : entry
                ? gt`Check a version restore`
                : gt`Check checkpoint history`,
            history.load,
            (value) => {
              if (verified(value))
                return restoreReport(
                  "ok",
                  action === "read"
                    ? "History refreshed."
                    : "Verified the requested change in local history.",
                );
              if (conflict)
                return restoreReport(
                  "failed",
                  "The selected checkpoint conflicts with the current app. History is readable. Keep both versions. Explain how to compare them before any separate merge. Do not replay or overwrite files.",
                );
              return restoreReport(
                "failed",
                value.dirty
                  ? "Unsaved changes remain. Preserve them and compare local history before any further changes."
                  : "History is readable but the requested change is unconfirmed. Compare the current version before any new restore. Do not repeat the write.",
              );
            },
          );
      next = recovered ?? next;
      if (next && verified(next)) setFailure("");
    }
    if (next) setList(next);
    setStale(!next);
    if (entry && next && verified(next)) {
      if (typeof receipt === "object" && receipt.blockedBeforeOpen) history.restored?.(true);
      else history.restored?.();
    }
    setBusy(null);
  }
  async function ask(request: string) {
    setBusy("ask");
    await history.ask(request).catch(() => {
      toastManager.add({ type: "error", title: gt`Could not open the chat.` });
    });
    setBusy(null);
  }
  const show = () => {
    setOpen(true);
    void refresh("read");
  };
  const item = (
    <MenuItem onClick={show}>
      <HistoryIcon />
      {gt`History`}
    </MenuItem>
  );
  return (
    <>
      {children({ anchor, item })}
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverPopup
          padding="none"
          align="end"
          anchor={trigger}
          width="lg"
          aria-label={gt`History`}
        >
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border px-3 py-2">
            <span className="text-sm font-semibold">{gt`History`}</span>
            {chat}
            <Button
              size="xs"
              variant={list?.dirty ? "secondary" : "ghost"}
              disabled={disabled}
              onClick={() => void refresh("save")}
            >
              <PlusIcon />
              {gt`Save checkpoint`}
            </Button>
          </div>
          {failure && (
            <p
              role="alert"
              className="border-b border-border px-3 py-2 text-xs text-muted-foreground"
            >
              {failure}
            </p>
          )}
          <ol className="max-h-96 overflow-y-auto py-1" aria-busy={busy !== null}>
            {list?.checkpoints.map((entry) => (
              <li
                key={entry.id}
                data-current={entry.current || undefined}
                className="group/checkpoint relative flex min-h-11 items-center gap-2.5 px-3 py-1.5"
              >
                <span
                  aria-hidden
                  className={cn(
                    "size-2 shrink-0 rounded-full border",
                    entry.current ? "border-primary bg-primary" : "border-muted-foreground/40",
                  )}
                />
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm">{entry.title}</span>
                  <span className="block text-xs text-muted-foreground">
                    {entry.current
                      ? list.dirty
                        ? gt`Unsaved changes`
                        : gt`Current`
                      : entry.at
                        ? formatRelativeTimeLabel(new Date(entry.at * 1000).toISOString(), m)
                        : gt`Where you started`}
                  </span>
                </span>
                {!disabled && entry.current && entry.id !== "original" && list.publication && (
                  <PublishMod
                    entry="mod_history"
                    {...list.publication}
                    onStart={() => setOpen(false)}
                  />
                )}
                {!entry.current && (
                  <span className="flex shrink-0 items-center gap-1 overflow-hidden pointer-fine:max-w-0 group-hover/checkpoint:max-w-none has-[:focus-visible]:max-w-none">
                    {entry.id !== "original" && (
                      <Button
                        size="xs"
                        variant="ghost"
                        disabled={disabled}
                        onClick={() =>
                          void ask(
                            `Undo the changes made to ${appName} after the "${entry.title}" version. Keep that version and everything before it.`,
                          )
                        }
                      >
                        {gt`Ask agent to undo`}
                      </Button>
                    )}
                    <Button
                      size="xs"
                      variant="outline"
                      disabled={disabled}
                      onClick={() => void refresh(entry)}
                    >
                      {busy === entry.id ? gt`Restoring…` : gt`Restore`}
                    </Button>
                  </span>
                )}
              </li>
            ))}
          </ol>
        </PopoverPopup>
      </Popover>
    </>
  );
}

function supportsSourceHistory(id: string) {
  return id === "t3" ? hasT3 : hasSource && isSourceEditableEditor(id);
}

function SourceHistory({
  app,
  children,
}: {
  readonly app: ArtcraftApp;
  readonly children: (slot: HistorySlot) => ReactNode;
}) {
  const chat = useSourceChat(true);
  const t3 = app.id === "t3";
  const history: CheckpointHistory = {
    load: async () => {
      const reply = await source({ action: t3 ? "checkpoints" : "editorCheckpoints", id: app.id });
      if (!Array.isArray(reply.checkpoints) || typeof reply.dirty !== "boolean")
        throw new Error("History is unavailable.");
      return {
        checkpoints: reply.checkpoints,
        dirty: reply.dirty,
        ...(reply.savedDigest ? { publication: { id: app.id, digest: reply.savedDigest } } : {}),
      };
    },
    save: async () => {
      const reply = await source({
        action: t3 ? "checkpointSave" : "editorCheckpointSave",
        id: app.id,
      });
      const saved = reply.checkpoints?.[0];
      if (!saved || saved.id === "original") throw new Error("No checkpoint returned.");
      return saved.id;
    },
    restore: async (checkpointId) => {
      const reply = await source({
        action: t3 ? "checkpointRestore" : "editorCheckpointRestore",
        id: app.id,
        checkpointId,
      });
      if (reply.restoreIssue) return reply.restoreIssue;
      if (reply.restoreBlocked) return "blocked";
      if (reply.conflict) return "conflict";
      if (reply.setupIssue === "cancelled" || reply.cancelled) return "declined";
      if (reply.setupIssue || (t3 ? !reply.applied : typeof reply.saved !== "boolean"))
        throw new Error("Restore is unconfirmed.");
      return reply.blockedBeforeOpen ? { blockedBeforeOpen: true } : {};
    },
    restored: (blank) => {
      // Live documents stay open. The reopen notice names affected tabs.
      if (blank)
        window.dispatchEvent(new CustomEvent("launcher-restore-blank", { detail: app.id }));
      else noteModChanges([{ appId: app.id, id: randomUUID() }]);
      window.dispatchEvent(new Event("launcher-source-updated"));
      window.dispatchEvent(new Event("launcher-mods-changed"));
    },
    ask: async (request) => {
      const reply = await source({ action: t3 ? "prepare" : "editorPrepare", id: app.id });
      if (!reply.workspace) throw new Error("The source is not ready.");
      await chat(reply.workspace, request);
      setEditor(app.id, true, { source: reply.workspace });
    },
  };
  const original = useOriginalEdition(app.id, app.name, !t3);
  return (
    <CheckpointHistoryHost history={history} appId={app.id} appName={app.name}>
      {(slot) =>
        children({
          ...slot,
          compare: original.item,
          marked: original.viewing,
          onOpen: original.refresh,
        })
      }
    </CheckpointHistoryHost>
  );
}

function CustomAppHistory({
  environmentId,
  appId,
  appName,
  children,
}: {
  readonly environmentId: EnvironmentId;
  readonly appId: string;
  readonly appName: string;
  readonly children: (slot: HistorySlot) => ReactNode;
}) {
  const list = useAtomCommand(customAppCheckpoints);
  const publish = useAtomCommand(publishCustomApp);
  const restore = useAtomCommand(restoreCustomAppCheckpoint);
  const agent = useCustomAppAgentChat(environmentId);
  const history: CheckpointHistory = {
    load: async () => {
      const result = await list({ environmentId, input: { appId } });
      if (result._tag !== "Success") throw new Error("History is unavailable.");
      return result.value;
    },
    save: async () => {
      // oxlint-disable-next-line t3code/no-untranslated-copy -- a commit subject stored in git, not interface copy
      const result = await publish({ environmentId, input: { appId, summary: "Checkpoint" } });
      if (result._tag !== "Success") throw new Error("Could not save.");
      return result.value.build.sha;
    },
    restore: async (checkpointId) => {
      const result = await restore({ environmentId, input: { appId, checkpointId } });
      if (result._tag !== "Success") throw new Error("Could not restore.");
      if (result.value.conflicts.length) return "conflict";
      if (!result.value.record) throw new Error("Restore is unconfirmed.");
      return { currentId: result.value.record.build.sha };
    },
    ask: (request) => agent.open(appId, appName, request),
  };
  return (
    <CheckpointHistoryHost history={history} appId={appId} appName={appName}>
      {children}
    </CheckpointHistoryHost>
  );
}

/** Offers History to the app header's `...` menu, for apps whose source this computer keeps. */
export function AppHistory({
  current,
  selected,
  enabled,
  children,
}: {
  readonly current: ArtcraftApp | undefined;
  readonly selected: ShellAppEntry | null | undefined;
  readonly enabled: boolean;
  readonly children: (slot: HistorySlot | null) => ReactNode;
}) {
  const environmentId = usePrimaryEnvironmentId();
  const editing = usePrimarySettings((settings) => settings.localAppEditingEnabled);
  const appId = selected && isElectron && editing ? customAppRecordId(selected) : undefined;
  const state = useEnvironmentQuery(
    environmentId && appId ? customAppsState({ environmentId, input: {} }) : null,
  );
  if (!enabled) return children(null);
  if (selected) {
    return environmentId && appId && state.data?.apps[appId] ? (
      <CustomAppHistory
        key={`${environmentId}:${appId}`}
        environmentId={environmentId}
        appId={appId}
        appName={selected.displayName}
      >
        {children}
      </CustomAppHistory>
    ) : (
      children(null)
    );
  }
  return current && supportsSourceHistory(current.id) ? (
    <SourceHistory key={current.id} app={current}>
      {children}
    </SourceHistory>
  ) : (
    children(null)
  );
}
