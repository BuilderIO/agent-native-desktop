import type { ShellAppEntry } from "@agent-native/shell";
import { AdvancedMenuItems } from "./customModAdvanced";
import type { ArtcraftApp } from "@agent-native/shell/artcraftCatalog";
import { isSourceEditableEditor } from "@agent-native/shell/editorSources";
import type { EnvironmentId } from "@t3tools/contracts";
import { useGT } from "gt-react";
import { EllipsisIcon, EyeIcon, HistoryIcon, PlusIcon, Undo2Icon } from "lucide-react";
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
import { formatRelativeTimeLabel } from "~/timestampFormat";
import { Button } from "../ui/button";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "../ui/menu";
import { Popover, PopoverPopup } from "../ui/popover";
import { toastManager } from "../ui/toast";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { confirmEditionSwitch } from "./editionSwitch";
import { noteModChanges, setEditor } from "./library";
import { hasSource, hasT3, source } from "./sourceClient";
import { OriginalMark, type HistorySlot } from "./historySlot";
import { useSourceChat } from "./useSourceChat";

export type CheckpointEntry = {
  readonly id: string;
  readonly title: string;
  /** Seconds since the epoch. */
  readonly at?: number;
  readonly current: boolean;
};
export type CheckpointList = { readonly checkpoints: readonly CheckpointEntry[]; dirty: boolean };

/** One app's version history. Every action is forward-only: a restore can itself be restored. */
export type CheckpointHistory = {
  readonly load: () => Promise<CheckpointList>;
  readonly save: () => Promise<void>;
  /** Resolves false when the version no longer fits the current app. */
  readonly restore: (id: string) => Promise<boolean>;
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
      const go = await confirmEditionSwitch(id, appName, async () => {
        if (shown.current !== id) return false;
        const status = await source({ action: "editorStatus", id });
        return status.canViewOriginal === true && (status.viewingOriginal === true) !== enabled;
      });
      if (!go) {
        setView((current) => ({ ...current, busy: false }));
        void read();
        return;
      }
      const reply = await source({ action: "editorViewOriginal", id, enabled });
      setView({
        available: reply.canViewOriginal === true,
        viewing: reply.viewingOriginal === true,
        busy: false,
      });
    } catch {
      setView((current) => ({ ...current, busy: false }));
      toastManager.add({ type: "error", title: gt("Could not switch versions.") });
    }
  }
  const item = view.available ? (
    <MenuItem disabled={view.busy} onClick={() => void toggle()}>
      {view.viewing ? <Undo2Icon /> : <EyeIcon />}
      {view.viewing ? gt("Back to my version") : gt("View original")}
    </MenuItem>
  ) : null;
  return { item, viewing: view.available && view.viewing, refresh: () => void read() };
}

/** Owns one app's History popover and hands its menu item to the `...` menu that hosts it. */
export function CheckpointHistoryHost({
  history,
  appName,
  children,
}: {
  readonly history: CheckpointHistory;
  readonly appName: string;
  readonly children: (slot: HistorySlot) => ReactNode;
}) {
  const gt = useGT();
  const [trigger, anchor] = useState<HTMLButtonElement | null>(null);
  const [open, setOpen] = useState(false);
  const [list, setList] = useState<CheckpointList | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [conflict, setConflict] = useState<CheckpointEntry | null>(null);
  async function refresh() {
    try {
      setList(await history.load());
    } catch {
      setList({ checkpoints: [], dirty: false });
    }
  }
  async function act(key: string, run: () => Promise<void>, failure: string) {
    setBusy(key);
    try {
      await run();
    } catch {
      toastManager.add({ type: "error", title: failure });
    }
    setBusy(null);
    await refresh();
  }
  const restore = (entry: CheckpointEntry) =>
    act(
      entry.id,
      async () => {
        setConflict(null);
        if (!(await history.restore(entry.id))) setConflict(entry);
      },
      gt("Could not restore this version."),
    );
  const ask = (request: string) =>
    act("ask", () => history.ask(request), gt("Could not open the chat."));
  const show = () => {
    setConflict(null);
    setOpen(true);
    void refresh();
  };
  const item = (
    <MenuItem onClick={show}>
      <HistoryIcon />
      {gt("History")}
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
          className="w-100"
          aria-label={gt("History")}
        >
          <div className="flex items-center justify-between gap-2 border-b border-border px-3 py-2">
            <span className="text-sm font-semibold">{gt("History")}</span>
            <Button
              size="xs"
              variant={list?.dirty ? "secondary" : "ghost"}
              disabled={busy !== null || list === null}
              onClick={() => void act("save", history.save, gt("Could not save a checkpoint."))}
            >
              <PlusIcon />
              {gt("Save checkpoint")}
            </Button>
          </div>
          {conflict && (
            <div role="alert" className="space-y-2 border-b border-border px-3 py-2 text-xs">
              <p className="text-muted-foreground">
                {gt("{title} no longer fits the current version of {appName}.", {
                  title: conflict.title,
                  appName,
                })}
              </p>
              <Button
                size="xs"
                variant="outline"
                disabled={busy !== null}
                onClick={() =>
                  void ask(
                    `Bring back the "${conflict.title}" version of ${appName} on top of the current app. It no longer applies cleanly, so resolve the differences and keep the newer upstream changes.`,
                  )
                }
              >
                {gt("Ask agent to fix")}
              </Button>
            </div>
          )}
          <ol className="max-h-96 overflow-y-auto py-1" aria-busy={list === null}>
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
                      ? gt("Current")
                      : entry.at
                        ? formatRelativeTimeLabel(new Date(entry.at * 1000).toISOString())
                        : gt("Where you started")}
                  </span>
                </span>
                {!entry.current && (
                  <span className="flex shrink-0 items-center gap-1 overflow-hidden pointer-fine:max-w-0 group-hover/checkpoint:max-w-none has-[:focus-visible]:max-w-none">
                    {entry.id !== "original" && (
                      <Button
                        size="xs"
                        variant="ghost"
                        disabled={busy !== null}
                        onClick={() =>
                          void ask(
                            `Undo the changes made to ${appName} after the "${entry.title}" version. Keep that version and everything before it.`,
                          )
                        }
                      >
                        {gt("Ask agent to undo")}
                      </Button>
                    )}
                    <Button
                      size="xs"
                      variant="outline"
                      disabled={busy !== null}
                      onClick={() => void restore(entry)}
                    >
                      {busy === entry.id ? gt("Restoring…") : gt("Restore")}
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

/** The `...` menu for apps whose header has no menu of its own. History is its only item. */
export function AppMoreMenu({
  slot,
  appId,
}: {
  readonly slot: HistorySlot;
  readonly appId?: string | undefined;
}) {
  const gt = useGT();
  const { anchor, item, compare, onOpen } = slot;
  return (
    <Menu onOpenChange={(open) => open && onOpen?.()}>
      <Tooltip>
        <TooltipTrigger
          render={
            <MenuTrigger
              ref={anchor}
              render={
                <Button
                  size="icon-sm"
                  variant="ghost"
                  className="relative"
                  aria-label={gt("More")}
                />
              }
            />
          }
        >
          <EllipsisIcon />
          <OriginalMark slot={slot} />
        </TooltipTrigger>
        <TooltipPopup>{gt("More")}</TooltipPopup>
      </Tooltip>
      <MenuPopup align="end">
        {compare}
        {item}
        {appId && <AdvancedMenuItems appId={appId} />}
      </MenuPopup>
    </Menu>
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
      return { checkpoints: reply.checkpoints ?? [], dirty: reply.dirty === true };
    },
    save: async () => {
      await source({ action: t3 ? "checkpointSave" : "editorCheckpointSave", id: app.id });
    },
    restore: async (checkpointId) => {
      const reply = await source({
        action: t3 ? "checkpointRestore" : "editorCheckpointRestore",
        id: app.id,
        checkpointId,
      });
      if (reply.conflict) return false;
      if (reply.setupIssue) throw new Error("Setup did not finish.");
      // Live documents stay open. The reopen notice names affected tabs.
      noteModChanges([{ appId: app.id, id: randomUUID() }]);
      window.dispatchEvent(new Event("launcher-source-updated"));
      window.dispatchEvent(new Event("launcher-mods-changed"));
      return true;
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
    <CheckpointHistoryHost history={history} appName={app.name}>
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
    },
    restore: async (checkpointId) => {
      const result = await restore({ environmentId, input: { appId, checkpointId } });
      if (result._tag !== "Success") throw new Error("Could not restore.");
      return result.value.conflicts.length === 0;
    },
    ask: (request) => agent.open(appId, appName, request),
  };
  return (
    <CheckpointHistoryHost history={history} appName={appName}>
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
        key={appId}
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
