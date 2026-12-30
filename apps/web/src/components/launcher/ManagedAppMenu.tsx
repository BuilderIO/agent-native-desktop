import { canSync, following, personalAction, unlink, usePersonalLibrary } from "./personalLibrary";
import { CloudIcon, CloudDownloadIcon, CloudOffIcon } from "lucide-react";
import { useBackgroundAction } from "./backgroundAction";
import { BackgroundChat } from "./BackgroundChat";
import { requestT3Update } from "./t3Update";
import { AppOptionsMenu } from "./AppOptionsMenu";
import { useGT } from "gt-react";
import {
  AppWindowIcon,
  CircleAlertIcon,
  ClockIcon,
  DownloadIcon,
  HammerIcon,
  PauseIcon,
  PlayIcon,
  UnlinkIcon,
} from "lucide-react";
import { Fragment, useEffect, useId, useState, type ReactNode } from "react";
import { MenuItem, MenuSeparator, MenuSub, MenuSubPopup, MenuSubTrigger } from "../ui/menu";
import { toastManager } from "../ui/toast";
import { editorShortcutHref } from "@t3tools/shared/appShortcutLink";
import { useMacShortcutMenu } from "../appPane/useMacAppMenu";
import { formatLauncherError, mailCraftBlocked, mailCraftQuitMessage } from "./launcherError";
import { artcraftIcons } from "./icons";
import { canLaunch, editors, isNativeApp, showCustomMods, t3App } from "./library";
import { ExcalidrawEditionMenu } from "./excalidrawEditionControls";
import { AdvancedMenuItems, runAdvancedAction, useAdvancedActions } from "./customModAdvanced";
import type { HistorySlot } from "./historySlot";
import { source, supportsProductionBuild, productionBuild } from "./sourceClient";

type Action = "install" | "update" | "open" | "remove";
const macName = "T3 (Custom)";
const macUpdate = { appId: "t3", action: "update", modId: "mac" } as const;

/** App actions share one overflow menu, separate from window layout. */
export function ManagedAppMenu({
  appId,
  storeActions,
  editing,
  showMacActions = false,
  history = null,
}: {
  readonly appId: string;
  readonly storeActions?: ReactNode;
  readonly editing?: { busy: boolean; onOpen: () => void; items: ReactNode };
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
  const listed = editors.find((entry) => entry.id === appId);
  // Nothing saved means nothing to rebuild: no items, so no separators around them either.
  const buildItems =
    builds && build?.updatePending ? (
      <MenuItem
        disabled={build.building}
        onClick={() => {
          if (!runAdvancedAction(appId, "review")) showCustomMods();
        }}
      >
        <DownloadIcon />
        {gt`Update ${{ name: listed?.name ?? appId }}`}
      </MenuItem>
    ) : builds && build?.rebuildable !== false ? (
      <BuildActions appId={appId} status={build} />
    ) : null;
  // Standalone Mac apps already have their own launcher.
  const shortcut = useMacShortcutMenu(
    listed && appId !== "t3" && !isNativeApp(listed) && canLaunch(listed)
      ? { name: listed.name, url: editorShortcutHref(listed.id), artwork: artcraftIcons[listed.id] }
      : null,
  );
  const sync = listed && canSync(listed) ? <SyncMenu app={listed} /> : null;
  const sections = [
    [
      "browser",
      open &&
        listed?.id === "mailcraft" &&
        isNativeApp(listed) &&
        localStorage.getItem("mailcraft.hasBrowserMailbox") === "true" && (
          <MenuItem
            onClick={() => window.dispatchEvent(new Event("mailcraft-browser-mailbox"))}
          >{gt`Browser mailbox`}</MenuItem>
        ),
    ],
    ["sync", sync],
    ["store", storeActions],
    ["editing", editing?.items],
    ["build", buildItems],
    ["mac", shortcut?.items],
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
          shortcut?.onOpenChange(true);
        }}
      >
        {actions}
      </ExcalidrawEditionMenu>
    );
  if (!showMacActions && !builds && !history && !storeActions && !editing && !shortcut && !sync)
    return null;
  return (
    <AppOptionsMenu
      label={gt`App options`}
      busy={busy || !!editing?.busy}
      history={history}
      onOpenChange={(next) => {
        setOpen(next);
        if (next) {
          editing?.onOpen();
          loadBuild();
          shortcut?.onOpenChange(true);
        }
      }}
    >
      {appId === "t3" ? (
        open && (
          <T3Menu>
            <T3Actions mac={showMacActions} setBusy={setBusy} builds={buildItems}>
              {sync}
              {history?.compare}
              {history?.item}
              {editing?.items}
            </T3Actions>
            {storeActions}
          </T3Menu>
        )
      ) : (
        <>
          {open && actions}
          {history && (
            <>
              {actions && <MenuSeparator />}
              {history.compare}
              {history.item}
            </>
          )}
          <AdvancedMenuItems appId={appId} />
        </>
      )}
    </AppOptionsMenu>
  );
}

function SyncMenu({ app }: { app: (typeof editors)[number] }) {
  const gt = useGT();
  const { library, busy, issues } = usePersonalLibrary();
  const item = library?.items.find((entry) => entry.app === app.id);
  if (busy.has(app.id))
    return (
      <MenuItem disabled>
        <ClockIcon />
        {gt`Syncing…`}
      </MenuItem>
    );
  if (!library || !item)
    return (
      <MenuItem onClick={() => void personalAction(app, "install")}>
        <CloudIcon />
        {gt`Sync across devices…`}
      </MenuItem>
    );
  const synced = following(item, library.owner);
  const error = issues.get(app.id);
  return (
    <MenuSub>
      <MenuSubTrigger>
        <CloudIcon />
        {error
          ? gt`Sync paused`
          : synced
            ? gt`Synced to your account`
            : gt`Version in your account`}
      </MenuSubTrigger>
      <MenuSubPopup>
        {error && (
          <MenuItem disabled className="max-w-64 whitespace-normal">
            {error}
          </MenuItem>
        )}
        {(!synced || error) && (
          <>
            <MenuItem onClick={() => void personalAction(app, "restore")}>
              <CloudDownloadIcon />
              {gt`Restore from account…`}
            </MenuItem>
            <MenuItem onClick={() => void personalAction(app, "install")}>
              <CloudIcon />
              {gt`Use this device’s version…`}
            </MenuItem>
          </>
        )}
        {synced && (
          <MenuItem onClick={() => unlink(app.id)}>
            <CloudOffIcon />
            {gt`Stop syncing this device`}
          </MenuItem>
        )}
        <MenuItem onClick={() => void personalAction(app, "uninstall")}>
          <UnlinkIcon />
          {gt`Remove from account…`}
        </MenuItem>
      </MenuSubPopup>
    </MenuSub>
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
            ? gt`Rebuild complete`
            : result.paused
              ? gt`Automatic rebuilds paused`
              : gt`Automatic rebuilds resumed`,
      });
    } catch (error) {
      toastManager.add({
        type: "error",
        title: mailCraftBlocked(appId, error)
          ? mailCraftQuitMessage()
          : command === "rebuild"
            ? gt`Could not rebuild. Finish setup and save your changes, then try again.`
            : gt`Could not change automatic rebuilds`,
      });
    }
  }
  if (!status)
    return (
      <MenuItem disabled>
        <HammerIcon />
        {status === null ? gt`Build options unavailable` : gt`Loading…`}
      </MenuItem>
    );
  return (
    <>
      <MenuItem disabled={status.building} onClick={() => void run("rebuild")}>
        <HammerIcon />
        {status.building ? gt`Rebuilding…` : gt`Rebuild`}
      </MenuItem>
      <MenuItem onClick={() => void run(status.paused ? "resume" : "pause")}>
        {status.paused ? (
          <>
            <PlayIcon />
            {gt`Resume automatic rebuilds`}
          </>
        ) : (
          <>
            <PauseIcon />
            {gt`Pause automatic rebuilds`}
          </>
        )}
      </MenuItem>
    </>
  );
}

function T3Menu({ children }: { readonly children: ReactNode }) {
  const gt = useGT();
  if (!useBackgroundAction(macUpdate)?.running) return children;
  // The agent may be waiting for input. Keep its chat reachable without
  // allowing a second install, rebuild or launch over the pending sync.
  return (
    <>
      <MenuItem disabled>
        <ClockIcon />
        {gt`Updating ${{ name: macName }}…`}
      </MenuItem>
      <BackgroundChat menu {...macUpdate} />
    </>
  );
}

function T3Actions({
  setBusy,
  mac,
  builds,
  children,
}: {
  readonly setBusy: (value: boolean) => void;
  readonly mac: boolean;
  readonly builds: ReactNode;
  readonly children: ReactNode;
}) {
  const gt = useGT();
  const description = useId();
  const latest = useAdvancedActions("t3").find(({ action }) => action === "latest");
  const [app, setApp] = useState<Awaited<ReturnType<typeof source>> | null>();
  const [onDesktop, setOnDesktop] = useState(false);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Refresh the installed bundle and shortcut from macOS on each menu open.
  useEffect(() => {
    if (!mac) return;
    void source({ action: "standaloneStatus" }).then(setApp, () => setApp(null));
    void source({ action: "desktopShortcut" }).then(
      (result) => setOnDesktop(!!result.enabled),
      () => undefined,
    );
  }, [mac]);
  async function run(action: Action) {
    setBusy(true);
    let released = false;
    function releaseMenu() {
      if (released) return;
      released = true;
      setBusy(false);
    }
    try {
      if (action === "update") {
        const result = await requestT3Update("mac", releaseMenu);
        if (result.status === "busy")
          toastManager.add({ type: "info", title: gt`Mac app will update when idle` });
        else if (result.status !== "ok" && result.status !== "declined")
          toastManager.add({
            type: "error",
            title: gt`Could not update the Mac app`,
            description: result.message,
          });
      } else if (action === "remove") await source({ action: "desktopShortcut", enabled: false });
      else {
        const result = await source({
          action: action === "install" ? "standaloneInstall" : "standaloneOpen",
        });
        if (result.reopenBlocked)
          toastManager.add({ type: "info", title: gt`Mac app will update when idle` });
      }
      if (action === "install")
        toastManager.add({
          type: "success",
          title: gt`T3 (Custom) is in Applications. Sign in separately on first launch.`,
        });
    } catch (cause) {
      const failures = {
        install: gt`Could not install the Mac app`,
        update: gt`Could not update the Mac app`,
        open: gt`Could not open ${{ name: macName }}`,
        remove: gt`Could not remove the desktop shortcut`,
      };
      const message = formatLauncherError(cause, "");
      toastManager.add({
        type: "error",
        title: failures[action],
        description: message || undefined,
      });
    }
    releaseMenu();
  }

  const installed = app?.enabled;
  // Upgrading T3 also refreshes its installed Mac copy. A Mac-only update just syncs the saved build.
  const deferred = !latest && !!app?.reopenBlocked;
  const pending = !!latest || (installed && (app.updatePending !== false || deferred));
  const name = installed ? macName : t3App.name;
  const title = latest?.updating
    ? gt`Updating ${{ name }}…`
    : pending
      ? gt`Update ${{ name }}`
      : gt`Open ${{ name }}`;
  const subtitle = latest?.updating
    ? gt`Replaying your mods…`
    : latest
      ? gt`Get the latest version with your mods`
      : deferred
        ? gt`Mac app will update when idle`
        : pending
          ? gt`Sync your saved changes to the Mac app`
          : gt`Up to date`;
  return (
    <>
      {mac && app === undefined ? (
        <MenuItem disabled>
          <AppWindowIcon />
          {gt`Loading…`}
        </MenuItem>
      ) : pending || installed ? (
        <MenuItem
          aria-label={title}
          aria-describedby={description}
          disabled={deferred || !!latest?.updating}
          onClick={latest?.run ?? (() => void run(pending ? "update" : "open"))}
        >
          {deferred || latest?.updating ? (
            <ClockIcon />
          ) : pending ? (
            <DownloadIcon />
          ) : (
            <AppWindowIcon />
          )}
          <span className="flex min-w-0 flex-col">
            <span className="font-medium">{title}</span>
            <span id={description} className="text-xs text-muted-foreground">
              {subtitle}
              {pending && !deferred && !latest && app?.keychainNotice && (
                <span className="block max-w-64 whitespace-normal">{app.keychainNotice}</span>
              )}
            </span>
          </span>
        </MenuItem>
      ) : null}
      {mac && app === null && (
        <MenuItem disabled>
          <CircleAlertIcon />
          {gt`Mac app status unavailable`}
        </MenuItem>
      )}
      {app && !installed && (
        <MenuItem onClick={() => void run("install")}>
          <DownloadIcon />
          {gt`Install ${{ name: macName }}`}
        </MenuItem>
      )}
      {mac && <BackgroundChat menu {...macUpdate} />}
      {children}
      <AdvancedMenuItems appId="t3">
        {builds}
        {onDesktop && (
          <MenuItem onClick={() => void run("remove")}>
            <UnlinkIcon />
            {gt`Remove desktop shortcut`}
          </MenuItem>
        )}
      </AdvancedMenuItems>
    </>
  );
}
