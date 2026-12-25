import { useAtomValue } from "@effect/atom-react";
import { shortcutLabelForCommand } from "~/keybindings";
import { primaryServerKeybindingsAtom } from "~/state/server";
import { observeResize } from "~/lib/observeResize";
import {
  showThreadTab,
  forgetThreadTab,
  hideThreadTabs,
  tabUsedElsewhere,
  useLauncherThreads,
} from "~/launcherThreadTabs";
import { restoreThreadTab } from "./ThreadTabs";
import { workspaceAppName } from "@agent-native/shell/appNames";
import { useCopyToClipboard } from "~/hooks/useCopyToClipboard";
import { MenuItem, MenuSeparator } from "../ui/menu";
import { toastManager } from "../ui/toast";
import { appLink } from "./storeLinks";
import { canUninstall, uninstallApp } from "./uninstall";
import { canOpenTabMods } from "./LocalWebMods";
import { LocalWebEditMenu } from "./LocalWebEditMenu";
import { ManagedAppMenu } from "./ManagedAppMenu";
import { WindowModeMenu } from "./WindowModeMenu";
import { hasT3Shortcut } from "./sourceClient";
import {
  closeWorkspaceAppTab,
  hideWorkspaceApp,
  openWorkspaceApp,
  reportWorkspaceAppError,
  shellAppKey,
  useWorkspaceAppMode,
  type ShellAppEntry,
} from "@agent-native/shell";
import type { ArtcraftApp } from "@agent-native/shell/artcraftCatalog";
import { contextMenuSourceOf, openContextMenuFromKeyboard } from "~/contextMenuSource";
import { readLocalApi } from "~/localApi";
import type { ContextMenuItem } from "@t3tools/contracts";
import { useLocation, useRouter } from "@tanstack/react-router";
import { useGT } from "gt-react";
import {
  MessageCircleIcon,
  PanelRightCloseIcon,
  PlusIcon,
  PuzzleIcon,
  LinkIcon,
  ShareIcon,
  Trash2Icon,
} from "lucide-react";
import { useEffect, useLayoutEffect, useRef, type Ref } from "react";
import { requestConfirmDialog } from "~/confirmDialog";
import { isLauncherIndex } from "~/lib/appLauncher";
import { cn } from "~/lib/utils";
import { dispatchMenuAction, registerCommands, registerMenuAction } from "~/shortcuts/dispatcher";
import { toggleChatBesideApp } from "~/lib/revealChatPane";
import { COLLAPSED_SIDEBAR_TITLEBAR_INSET_CLASS } from "~/workspaceTitlebar";
import { AppPaneMoreMenu } from "../appPane/AppPaneMoreMenu";
import { Button } from "../ui/button";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { tabKey, useLauncherTabOrder, type Tab } from "./useLauncherTabOrder";
import {
  closeAppTab,
  closeAppTabs,
  closeEditor,
  isChatShown,
  isLocalApp,
  setAppPaneHidden,
  setEditor,
  setPickerOpen,
  showModsDrawer,
  toggleDrawer,
  useLibrary,
  watchesBeforeUnload,
} from "./library";
import { restoreWindowWidth } from "./windowWidth";
import { useEditorChat } from "./useEditorChat";
import { PaneTab, paneTabTriggerClass } from "./PaneTab";
import { AppTile } from "./StoreArt";
import { WorkspaceModsButton } from "./WorkspaceAppDetail";
import { WorkspaceAppNavButtons } from "./WorkspaceAppNavButtons";
import { AppHistory } from "./CheckpointPopover";

/**
 * The header over the right pane only: the open apps as tabs, the + that opens My Apps in this pane,
 * Mods and the pane toggle. The chat column and the sidebar own their own headers, so this never
 * spans the window. It is mounted wherever the app pane is visible (`LauncherSurface` for editors,
 * the app column in `_chat` for workspace apps), never in both.
 */
export function LauncherTabs({
  localAppActions,
  reloadEdition,
  preparing,
}: {
  preparing?:
    | { app: ArtcraftApp; dismiss: () => void; reveal?: (() => void) | undefined }
    | undefined;
  localAppActions?: Ref<HTMLDivElement>;
  reloadEdition?: (id: string) => Promise<void>;
}) {
  const gt = useGT();
  const { panel, modsBesideChat, sideChat, styleWorkspace, pickerOpen, library } = useLibrary();
  const { thread, owner, owned, selected, activeTab, current, selectedKey, figcraft, ordered } =
    useLauncherTabOrder();
  const router = useRouter();
  const path = useLocation({ select: (location) => location.pathname });
  const index = useLocation({ select: isLauncherIndex });
  const appMode = useWorkspaceAppMode();
  const keybindings = useAtomValue(primaryServerKeybindingsAtom);
  const tabShortcut = shortcutLabelForCommand(keybindings, "workspaceApp.newTab");
  const hideShortcut = shortcutLabelForCommand(keybindings, "rightPanel.toggle");
  const activeDocument =
    selectedKey === "figcraft" ? figcraft?.documents.find((doc) => doc.active)?.id : undefined;
  const selectedTab = preparing?.app.id ?? activeDocument ?? selectedKey;
  const strip = useRef<HTMLDivElement>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- A showing app pane gives back the width Shrink to chat took.
  useEffect(() => void restoreWindowWidth(), []);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reveal the selected app in an overflowing native title bar
  useLayoutEffect(() => {
    const container = strip.current;
    if (!container || selectedTab === undefined) return;
    const reveal = () =>
      container
        .querySelector('[aria-current="page"]')
        ?.scrollIntoView({ block: "nearest", inline: "nearest" });
    reveal();
    return observeResize(container, reveal);
  }, [selectedTab]);
  // The + opens My Apps inside this pane; the sidebar and the chat stay as they are.
  function newTab() {
    if (preparing) return;
    setPickerOpen(true);
  }
  function hidePane() {
    if (preparing) return preparing.dismiss();
    setPickerOpen(false);
    if (owner) hideThreadTabs(owner);
    if (selected) hideWorkspaceApp();
    else if (current) {
      if (!sideChat) toggleChat();
      setAppPaneHidden(true);
    }
  }
  function bindShortcuts(node: HTMLElement | null) {
    if (!node) return;
    const unregister = registerCommands(
      {
        "rightPanel.toggle": (event) => {
          if (!canHidePane) return false;
          event.preventDefault();
          event.stopPropagation();
          if (!event.repeat) hidePane();
        },
        "workspaceApp.newTab": (event) => {
          event.preventDefault();
          event.stopPropagation();
          if (!event.repeat) newTab();
        },
      },
      { capture: true },
    );
    const unsubscribe = registerMenuAction("workspaceApp.newTab", newTab);
    return () => {
      unregister();
      unsubscribe();
    };
  }
  const emptyPane = pickerOpen && !selected && !current;
  const chatVisible = selected
    ? appMode === "panel"
    : !!preparing || emptyPane || isChatShown({ panel, modsBesideChat });
  const chatLabel = chatVisible ? gt`Hide chat` : gt`Chat`;
  const supportsChat = current !== undefined && !isLocalApp(current);
  const canHidePane = !!preparing || emptyPane || !!selected || sideChat || supportsChat;
  const supportsMods = supportsChat && activeTab && canOpenTabMods(activeTab);
  const storeApp =
    current && !isLocalApp(current) && library.installed[current.id] ? current : null;
  const drawer = panel === "mods";
  const toggleChat = useEditorChat(current?.id, activeDocument);
  function switchTo(app: ArtcraftApp | ShellAppEntry) {
    setPickerOpen(false);
    if (owner && owned && !styleWorkspace) {
      const key = tabKey(app);
      showThreadTab(owner, key, chatVisible);
      restoreThreadTab(owner, key, chatVisible);
      return;
    }
    // Keep the current conversation mounted. Source edits belong to their own checkout.
    const follow =
      !styleWorkspace &&
      (current ? chatVisible && sideChat : thread !== null && (!selected || chatVisible));
    if ("appId" in app) {
      setEditor(null);
      void openWorkspaceApp(app, follow ? "panel" : "fullPage", { persist: false }).catch(() =>
        reportWorkspaceAppError(gt`Could not open ${{ name: workspaceAppName(app) }}.`),
      );
    } else {
      hideWorkspaceApp();
      if (follow && !isLocalApp(app)) {
        setEditor(app.id, true);
        return;
      }
      setEditor(app.id);
      if (!index) void router.navigate({ to: "/", search: {} });
    }
  }
  async function close(app: ArtcraftApp | ShellAppEntry, confirmed = false) {
    if (owner && owned) {
      const key = tabKey(app);
      const shared = tabUsedElsewhere(owner, key);
      const watched = !("appId" in app) && watchesBeforeUnload(app.id);
      if (
        !shared &&
        !confirmed &&
        !("appId" in app) &&
        !watched &&
        !(await requestConfirmDialog(
          gt`Close ${{ name: app.name }}? Save your work first. Unsaved changes may be lost.`,
        ))
      )
        return;
      if (!shared) {
        if ("appId" in app) {
          if (!(await closeWorkspaceAppTab(app))) return;
        } else if (watched) {
          if (!(await closeAppTab(app.id, { force: confirmed }))) return;
        } else closeEditor(app.id);
      }
      const wasActive = useLauncherThreads.getState().get(owner)?.active === key;
      forgetThreadTab(owner, key);
      if (wasActive && router.state.location.pathname === path) {
        const next = useLauncherThreads.getState().get(owner);
        restoreThreadTab(owner, next?.active ?? null, next?.chat ?? true);
      }
      return;
    }
    if ("appId" in app) {
      await closeWorkspaceAppTab(app);
      return;
    }
    if (watchesBeforeUnload(app.id)) {
      if (!(await closeAppTab(app.id, { force: confirmed }))) return;
      if (app === current && !index) void router.navigate({ to: "/", search: {} });
      return;
    }
    if (
      !confirmed &&
      !(await requestConfirmDialog(
        gt`Close ${{ name: app.name }}? Save your work first. Unsaved changes may be lost.`,
      ))
    )
      return;
    closeEditor(app.id);
    if (app === current && !index) void router.navigate({ to: "/", search: {} });
  }

  type Action = "new-tab" | "new-file" | "duplicate" | "close" | "others" | "right" | "all";
  async function closeTab({ app, doc }: Tab, confirmed = false) {
    if (!doc) return close(app, confirmed);
    if (selectedKey !== "figcraft") switchTo(app);
    figcraft?.send({ action: "close", id: doc.id });
  }
  async function showMenu(event: React.MouseEvent, target: Tab) {
    const api = readLocalApi();
    if (!api) return;
    event.preventDefault();
    event.stopPropagation();
    const right = ordered.slice(ordered.indexOf(target) + 1);
    const items: ContextMenuItem<Action>[] = [{ id: "new-tab", label: gt`New tab` }];
    if (target.doc)
      items.push(
        { id: "new-file", label: gt`New file` },
        { id: "duplicate", label: gt`Duplicate` },
      );
    items.push(
      { id: "close", label: gt`Close tab` },
      { id: "others", label: gt`Close others`, disabled: ordered.length === 1 },
      { id: "right", label: gt`Close to the right`, disabled: !right.length },
      { id: "all", label: gt`Close all` },
    );
    const action = await api.contextMenu.show(
      items,
      { x: event.clientX, y: event.clientY },
      contextMenuSourceOf(event),
    );
    if (!action) return;
    if (action === "new-tab") return newTab();
    if (action === "new-file" || action === "duplicate") {
      if (!target.doc) return;
      if (selectedKey !== "figcraft") switchTo(target.app);
      figcraft?.send(
        action === "new-file" ? { action: "new" } : { action: "duplicate", id: target.doc.id },
      );
      return;
    }
    if (action === "close") return closeTab(target);
    if (action !== "others" && action !== "right" && action !== "all") return;
    const closing =
      action === "others"
        ? ordered.filter((item) => item !== target)
        : action === "right"
          ? right
          : ordered;
    const isSharedTab = (app: ArtcraftApp | ShellAppEntry) =>
      !!(owner && owned && tabUsedElsewhere(owner, tabKey(app)));
    const needsGenericConfirm = closing.some(
      ({ app, doc }) =>
        !doc && !("appId" in app) && !isSharedTab(app) && !watchesBeforeUnload(app.id),
    );
    const watchedToClose = closing
      .filter(
        ({ app, doc }) =>
          !doc && !("appId" in app) && !isSharedTab(app) && watchesBeforeUnload(app.id),
      )
      .map(({ app }) => (app as ArtcraftApp).id);
    // Ask before retiring any tabs. Workspace guests and individual documents
    // still have their own veto, including edits made while this menu was open.
    if (
      needsGenericConfirm &&
      !(await requestConfirmDialog(
        gt`Close these tabs? Save your work first. Unsaved changes may be lost.`,
      ))
    )
      return;
    let closedWatched = false;
    if (!needsGenericConfirm && watchedToClose.length > 0) {
      if (!(await closeAppTabs(watchedToClose))) return;
      closedWatched = true;
    }
    for (const item of closing) {
      if (
        closedWatched &&
        !item.doc &&
        !("appId" in item.app) &&
        watchedToClose.includes(item.app.id)
      ) {
        if (owner && owned) {
          const key = tabKey(item.app);
          const wasActive = useLauncherThreads.getState().get(owner)?.active === key;
          forgetThreadTab(owner, key);
          if (wasActive && router.state.location.pathname === path) {
            const next = useLauncherThreads.getState().get(owner);
            restoreThreadTab(owner, next?.active ?? null, next?.chat ?? true);
          }
        }
        continue;
      }
      if (owned || item.doc || "appId" in item.app) await closeTab(item, true);
      else if (watchesBeforeUnload(item.app.id)) await closeAppTab(item.app.id, { force: true });
      else closeEditor(item.app.id);
    }
    if (
      action === "others" ||
      (action === "right" && closing.some((item) => item.app === current || item.app === selected))
    ) {
      if (selectedKey !== ("appId" in target.app ? shellAppKey(target.app) : target.app.id))
        switchTo(target.app);
      if (target.doc) figcraft?.send({ action: "switch", id: target.doc.id });
    } else if (!owned && !index && closing.some((item) => !item.doc && item.app === current))
      void router.navigate({ to: "/", search: {} });
  }
  function tab(item: Tab) {
    const { app, doc } = item;
    const workspace = "appId" in app;
    const name = workspace
      ? workspaceAppName(app)
      : doc && figcraft?.documents.length !== 1
        ? doc.name
        : app.name;
    const id = workspace ? shellAppKey(app) : app.id;
    const focused =
      !pickerOpen && (preparing?.app.id ?? selectedKey) === id && (!doc || doc.active);
    const trigger = (
      <button
        type="button"
        onClick={() => {
          if (preparing) return;
          if (selectedKey !== id) switchTo(app);
          else if (pickerOpen) setPickerOpen(false);
          else if (drawer) toggleDrawer();
          if (doc) figcraft?.send({ action: "switch", id: doc.id });
        }}
        aria-label={doc ? name : undefined}
        aria-description={doc?.name}
        onKeyDown={openContextMenuFromKeyboard}
        data-launcher-tab-target=""
        aria-current={focused ? "page" : undefined}
        className={paneTabTriggerClass}
      >
        <AppTile app={app} small />
        <span className="max-w-52 truncate">{name}</span>
        {doc?.dirty && (
          <span
            aria-label={gt`Unsaved changes`}
            role="img"
            className="size-1.5 rounded-full bg-current"
          />
        )}
      </button>
    );
    return (
      <PaneTab
        key={doc ? `${id}-${doc.id}` : id}
        name={name}
        active={focused}
        className="shrink-0"
        onContextMenu={preparing ? undefined : (event) => void showMenu(event, item)}
        onClose={preparing?.dismiss ?? (!doc || focused ? () => void closeTab(item) : undefined)}
      >
        {trigger}
      </PaneTab>
    );
  }
  return (
    <nav
      ref={bindShortcuts}
      aria-label={gt`Open apps`}
      className={cn(
        "drag-region @container flex bg-sidebar h-(--workspace-topbar-height) min-w-0 shrink-0 items-center gap-1 border-b border-border px-2 wco:pr-(--workspace-native-controls-inset)",
        // With the chat hidden this header is the first visible column, so it clears the sidebar toggle.
        !chatVisible && COLLAPSED_SIDEBAR_TITLEBAR_INSET_CLASS,
      )}
    >
      {preparing?.reveal && (
        <Button size="icon-sm" variant="ghost" aria-label={gt`Chat`} onClick={preparing.reveal}>
          <MessageCircleIcon />
        </Button>
      )}
      {!chatVisible && (selected || current) && (
        <Button
          size="icon-sm"
          variant="ghost"
          title={chatLabel}
          aria-expanded={false}
          aria-label={chatLabel}
          onClick={() => {
            if (selected) toggleChatBesideApp();
            else if (current && isLocalApp(current))
              dispatchMenuAction(`launcher.localChat.${current.id}`);
            else toggleChat();
          }}
        >
          <MessageCircleIcon className="size-4" />
        </Button>
      )}
      <div
        ref={strip}
        className="flex min-w-0 items-center gap-1 overflow-x-auto px-0.5 py-1 [scrollbar-width:none]"
      >
        {(preparing ? [{ app: preparing.app }] : ordered).map(tab)}
      </div>
      {!emptyPane && !preparing && (
        <Tooltip>
          <TooltipTrigger
            render={
              <Button
                variant={pickerOpen ? "secondary" : "ghost"}
                size="icon-sm"
                aria-label={gt`New tab`}
                aria-expanded={pickerOpen}
                onClick={newTab}
              />
            }
          >
            <PlusIcon />
          </TooltipTrigger>
          <TooltipPopup>
            {gt`New tab`}
            {tabShortcut ? ` · ${tabShortcut}` : null}
          </TooltipPopup>
        </Tooltip>
      )}
      <div className="min-w-3 flex-1 [-webkit-app-region:drag]" />
      <AppHistory
        current={current}
        selected={selected}
        enabled={selected ? !pickerOpen : supportsMods === true}
      >
        {(history) => (
          <>
            {current && <WindowModeMenu appId={current.id} />}
            {selected && !pickerOpen && (
              <WorkspaceAppNavButtons key={`nav-${selectedKey}`} app={selected} />
            )}
            {selected && !pickerOpen && <WorkspaceModsButton key={selectedKey} app={selected} />}
            {supportsMods && (
              <Tooltip>
                <TooltipTrigger
                  render={
                    <Button
                      size="icon-sm"
                      variant={drawer && !pickerOpen ? "secondary" : "ghost"}
                      aria-label={gt`Mods`}
                      aria-expanded={drawer && !pickerOpen}
                      onClick={() => {
                        if (pickerOpen) showModsDrawer();
                        else toggleDrawer();
                      }}
                    />
                  }
                >
                  <PuzzleIcon className="size-4" />
                </TooltipTrigger>
                <TooltipPopup>{gt`Mods`}</TooltipPopup>
              </Tooltip>
            )}
            {current &&
              (current.id === "t3" || !pickerOpen) &&
              (current.id === "code-server" && reloadEdition ? (
                <LocalWebEditMenu
                  appId={current.id}
                  name={current.name}
                  history={history}
                  storeActions={
                    storeApp && <StoreAppActions app={storeApp} supportsMods={!!supportsMods} />
                  }
                  reload={() => reloadEdition(current.id)}
                />
              ) : (
                <ManagedAppMenu
                  key={current.id}
                  appId={current.id}
                  storeActions={
                    storeApp && <StoreAppActions app={storeApp} supportsMods={!!supportsMods} />
                  }
                  showMacActions={current.id === "t3" && hasT3Shortcut}
                  history={history}
                />
              ))}
            {selected && !pickerOpen && (
              <AppPaneMoreMenu
                key={`options-${selectedKey}`}
                entry={selected}
                showAppSettings
                mode={appMode}
                history={history}
                storeActions={
                  library.installedProfiles.includes(selected.profileId) && (
                    <StoreAppActions app={selected} supportsMods={false} />
                  )
                }
              />
            )}
          </>
        )}
      </AppHistory>
      {current && (isLocalApp(current) || current.id === "code-server") && !pickerOpen && (
        <div ref={localAppActions} className="contents" />
      )}
      {canHidePane && (
        <Tooltip>
          <TooltipTrigger
            render={
              <Button
                size="icon-sm"
                variant="ghost"
                aria-label={gt`Hide app pane`}
                onClick={hidePane}
              />
            }
          >
            <PanelRightCloseIcon />
          </TooltipTrigger>
          <TooltipPopup>
            {gt`Hide app pane`}
            {hideShortcut ? ` · ${hideShortcut}` : null}
          </TooltipPopup>
        </Tooltip>
      )}
    </nav>
  );
}

function StoreAppActions({
  app,
  supportsMods,
}: {
  app: ArtcraftApp | ShellAppEntry;
  supportsMods: boolean;
}) {
  const gt = useGT();
  const link = appLink("appId" in app ? app.catalogId : app.id);
  const t3 = "id" in app && app.id === "t3";
  const { copyToClipboard } = useCopyToClipboard({
    onCopy: () => toastManager.add({ type: "success", title: gt`URL copied` }),
    onError: () => toastManager.add({ type: "error", title: gt`Could not copy` }),
  });
  return (
    <>
      {supportsMods && !t3 && (
        <MenuItem onClick={showModsDrawer}>
          <PuzzleIcon />
          {gt`Mods`}
        </MenuItem>
      )}
      {link && (
        <MenuItem onClick={() => copyToClipboard(link, undefined)}>
          {t3 ? <LinkIcon /> : <ShareIcon />}
          {t3 ? gt`Copy link` : gt`Share`}
        </MenuItem>
      )}
      {("appId" in app || canUninstall(app, true)) && (
        <>
          {(supportsMods || link) && <MenuSeparator />}
          <MenuItem variant="destructive" onClick={() => void uninstallApp(app)}>
            <Trash2Icon />
            {gt`Uninstall…`}
          </MenuItem>
        </>
      )}
    </>
  );
}
