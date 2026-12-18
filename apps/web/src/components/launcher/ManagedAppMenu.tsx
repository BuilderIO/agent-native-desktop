import { useGT } from "gt-react";
import {
  DownloadIcon,
  EllipsisIcon,
  LinkIcon,
  PauseIcon,
  PlayIcon,
  RefreshCwIcon,
  UnlinkIcon,
} from "lucide-react";
import { Fragment, useEffect, useState, type ReactNode } from "react";
import { Button } from "../ui/button";
import { Menu, MenuItem, MenuPopup, MenuSeparator, MenuTrigger } from "../ui/menu";
import { Spinner } from "../ui/spinner";
import { toastManager } from "../ui/toast";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { editorShortcutHref } from "@t3tools/shared/appShortcutLink";
import { useMacAppShortcut } from "../appPane/useMacAppShortcut";
import { formatLauncherError } from "./launcherError";
import { artcraftIcons } from "./icons";
import { canLaunch, editors, isNativeApp } from "./library";
import { ExcalidrawEditionMenu } from "./excalidrawEditionControls";
import { AdvancedMenuItems } from "./customModAdvanced";
import { OriginalMark, type HistorySlot } from "./historySlot";
import { source, supportsProductionBuild, productionBuild } from "./sourceClient";

type Action = "install" | "update" | "remove";

/** App actions share one overflow menu, separate from window layout. */
export function ManagedAppMenu({
  appId,
  storeActions,
  showMacActions = false,
  history = null,
}: {
  readonly appId: string;
  readonly storeActions?: ReactNode;
  readonly showMacActions?: boolean;
  readonly history?: HistorySlot | null;
}) {
  const gt = useGT();
  const [busy, setBusy] = useState(false);
  const [open, setOpen] = useState(false);
  const builds = supportsProductionBuild(appId);
  const [build, setBuild] = useState<BuildStatus | null>();
  // Read the host's current per-app build state each time the menu opens.
  function loadBuild() {
    if (!builds) return;
    setBuild(undefined);
    void productionBuild(appId, "status").then(setBuild, () => setBuild(null));
  }
  // Nothing saved means nothing to rebuild: no items, so no separators around them either.
  const buildItems =
    builds && build?.rebuildable !== false ? <BuildActions appId={appId} status={build} /> : null;
  // Standalone Mac apps already have their own launcher.
  const listed = editors.find((entry) => entry.id === appId);
  const shortcut = useMacAppShortcut(
    listed && appId !== "t3" && !isNativeApp(listed) && canLaunch(listed)
      ? { name: listed.name, url: editorShortcutHref(listed.id), artwork: artcraftIcons[listed.id] }
      : null,
  );
  const shortcutItem = shortcut && (
    <MenuItem disabled={shortcut.disabled} onClick={shortcut.toggle}>
      {shortcut.installed ? <UnlinkIcon /> : <LinkIcon />}
      {shortcut.installed === undefined
        ? gt("Checking Mac shortcut…")
        : shortcut.installed === null
          ? gt("Mac shortcut unavailable")
          : shortcut.installed
            ? gt("Remove Mac shortcut")
            : gt("Add Mac shortcut")}
    </MenuItem>
  );
  const sections = [
    ["store", storeActions],
    ["build", buildItems],
    ["mac", shortcutItem],
  ].filter(([, section]) => section);
  const actions = sections.length ? (
    <>
      {sections.map(([name, section], index) => (
        <Fragment key={name as string}>
          {index > 0 && <MenuSeparator />}
          {section}
        </Fragment>
      ))}
    </>
  ) : null;
  if (appId === "excalidraw")
    return (
      <ExcalidrawEditionMenu
        history={history}
        onOpen={() => {
          loadBuild();
          shortcut?.refresh(true);
        }}
      >
        {actions}
      </ExcalidrawEditionMenu>
    );
  if (!showMacActions && !builds && !history && !storeActions && !shortcut) return null;
  const label = showMacActions ? gt("Mac app options") : gt("App options");
  return (
    <Menu
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (next) {
          loadBuild();
          shortcut?.refresh(true);
          history?.onOpen?.();
        }
      }}
    >
      <Tooltip>
        <TooltipTrigger
          render={
            <MenuTrigger
              ref={history?.anchor}
              render={
                <Button
                  size="icon-sm"
                  variant="ghost"
                  className="relative"
                  aria-label={label}
                  aria-busy={busy}
                  disabled={busy}
                />
              }
            />
          }
        >
          {busy ? <Spinner /> : <EllipsisIcon />}
          <OriginalMark slot={history} />
        </TooltipTrigger>
        <TooltipPopup>{label}</TooltipPopup>
      </Tooltip>
      <MenuPopup align="end">
        {open && actions}
        {open && showMacActions && <MacActions setBusy={setBusy} separate={!!actions} />}
        {history && (
          <>
            {(showMacActions || actions) && <MenuSeparator />}
            {history.compare}
            {history.item}
          </>
        )}
        <AdvancedMenuItems appId={appId} />
      </MenuPopup>
    </Menu>
  );
}

type BuildStatus = Awaited<ReturnType<typeof productionBuild>>;

function BuildActions({
  appId,
  status,
}: {
  readonly appId: string;
  readonly status: BuildStatus | null | undefined;
}) {
  const gt = useGT();

  async function run(command: "pause" | "resume" | "rebuild") {
    try {
      const result = await productionBuild(appId, command);
      toastManager.add({
        type: "success",
        title:
          command === "rebuild"
            ? gt("Rebuild complete")
            : result.paused
              ? gt("Automatic rebuilds paused")
              : gt("Automatic rebuilds resumed"),
      });
    } catch {
      toastManager.add({
        type: "error",
        title:
          command === "rebuild"
            ? gt("Could not rebuild. Finish setup and save your changes, then try again.")
            : gt("Could not change automatic rebuilds"),
      });
    }
  }
  if (!status)
    return (
      <MenuItem disabled>
        {status === null ? gt("Build options unavailable") : gt("Loading…")}
      </MenuItem>
    );
  return (
    <>
      <MenuItem disabled={status.building} onClick={() => void run("rebuild")}>
        <RefreshCwIcon />
        {status.building ? gt("Rebuilding…") : gt("Rebuild")}
      </MenuItem>
      <MenuItem onClick={() => void run(status.paused ? "resume" : "pause")}>
        {status.paused ? (
          <>
            <PlayIcon />
            {gt("Resume automatic rebuilds")}
          </>
        ) : (
          <>
            <PauseIcon />
            {gt("Pause automatic rebuilds")}
          </>
        )}
      </MenuItem>
    </>
  );
}

function MacActions({
  setBusy,
  separate,
}: {
  readonly setBusy: (value: boolean) => void;
  readonly separate: boolean;
}) {
  const gt = useGT();
  const [app, setApp] = useState<Awaited<ReturnType<typeof source>>>();
  const [onDesktop, setOnDesktop] = useState(false);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Refresh the installed bundle and shortcut from macOS on each menu open.
  useEffect(() => {
    void source({ action: "standaloneStatus" }).then(setApp, () => undefined);
    void source({ action: "desktopShortcut" }).then(
      (result) => setOnDesktop(!!result.enabled),
      () => undefined,
    );
  }, []);
  async function run(action: Action) {
    setBusy(true);
    try {
      if (action === "remove") await source({ action: "desktopShortcut", enabled: false });
      else {
        const result = await source({
          action: action === "install" ? "standaloneInstall" : "standaloneOpen",
        });
        if (result.reopenBlocked)
          toastManager.add({ type: "info", title: gt("Mac app will update when idle") });
      }
      if (action === "install")
        toastManager.add({
          type: "success",
          title: gt("T3 (Custom) is in Applications. Sign in separately on first launch."),
        });
    } catch (cause) {
      const failures = {
        install: gt("Could not install the Mac app"),
        update: gt("Could not update the Mac app"),
        remove: gt("Could not remove from Desktop"),
      };
      const message = formatLauncherError(cause, "");
      toastManager.add({
        type: "error",
        title: failures[action],
        description: message || undefined,
      });
    }
    setBusy(false);
  }

  if (!app && !onDesktop) return null;
  return (
    <>
      {separate && <MenuSeparator />}
      {app?.enabled ? (
        <MenuItem disabled={app.reopenBlocked} onClick={() => void run("update")}>
          <RefreshCwIcon className="text-muted-foreground" />
          {app.reopenBlocked
            ? gt("Mac app will update when idle")
            : app.updatePending === false
              ? gt("Open Mac app")
              : gt("Update Mac app")}
        </MenuItem>
      ) : app ? (
        <MenuItem onClick={() => void run("install")}>
          <DownloadIcon className="text-muted-foreground" />
          {gt("Install as Mac app")}
        </MenuItem>
      ) : null}
      {onDesktop ? (
        <MenuItem onClick={() => void run("remove")}>
          <UnlinkIcon className="text-muted-foreground" />
          {gt("Remove from Desktop")}
        </MenuItem>
      ) : null}
    </>
  );
}
