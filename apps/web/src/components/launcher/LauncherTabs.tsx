import { observeResize } from "~/lib/observeResize";
import { threadAppKeyForRoute } from "~/appChatStore";
import {
  showThreadTab,
  forgetThreadTab,
  hideThreadTabs,
  tabUsedElsewhere,
  useLauncherThreads,
  type LauncherTabKey,
} from "~/launcherThreadTabs";
import { restoreThreadTab } from "./ThreadTabs";
import { AppWindowMenu } from "./AppWindowMenu";
import {
  closeWorkspaceAppTab,
  hideWorkspaceApp,
  openWorkspaceApp,
  reportWorkspaceAppError,
  shellAppKey,
  useWorkspaceApp,
  useWorkspaceAppMode,
  useWorkspaceAppCache,
  useInstalledWorkspaceAppEntries,
  type ShellAppEntry,
} from "@agent-native/shell";
import type { ArtcraftApp } from "@agent-native/shell/artcraftCatalog";
import { isSourceEditableEditor } from "@agent-native/shell/editorSources";
import { contextMenuSourceOf, openContextMenuFromKeyboard } from "~/contextMenuSource";
import { readLocalApi } from "~/localApi";
import { type ContextMenuItem, APP_TAB_NAVIGATION_COMMANDS } from "@t3tools/contracts";
import { threadJumpIndexFromCommand } from "~/keybindings";
import { useLocation, useRouter } from "@tanstack/react-router";
import { useGT } from "gt-react";
import { MessageCircleIcon, PlusIcon, PuzzleIcon, XIcon } from "lucide-react";
import { useLayoutEffect, useRef, type Ref } from "react";
import { requestConfirmDialog } from "~/confirmDialog";
import { useThreadRouteTarget } from "~/hooks/useThreadRouteTarget";
import { isLauncherIndex, useLauncherPreview } from "~/lib/appLauncher";
import { cn } from "~/lib/utils";
import {
  type CommandHandlers,
  dispatchMenuAction,
  registerCommands,
  registerMenuAction,
} from "~/shortcuts/dispatcher";
import { toggleChatBesideApp } from "~/lib/revealChatPane";
import { COLLAPSED_SIDEBAR_TITLEBAR_INSET_CLASS } from "~/workspaceTitlebar";
import { AppPaneMoreMenu } from "../appPane/AppPaneMoreMenu";
import { Button } from "../ui/button";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { useFigcraftTabs, type FigcraftDocument } from "./FigcraftTabs";
import {
  closeEditor,
  editors,
  supportsCanvasRecipes,
  canMatchTheme,
  isLocalApp,
  setAppPaneHidden,
  setEditor,
  setPickerOpen,
  toggleDrawer,
  useLibrary,
} from "./library";
import { hasSource } from "./sourceClient";
import { useEditorChat } from "./useEditorChat";
import { AppTile } from "./StoreArt";
import { WorkspaceModsButton } from "./WorkspaceAppDetail";

/**
 * The header over the right pane only: the open apps as tabs, the + that opens My Apps in this pane,
 * Mods and the pane's close X. The chat column and the sidebar own their own headers, so this never
 * spans the window. It is mounted wherever the app pane is visible (`LauncherSurface` for editors,
 * the app column in `_chat` for workspace apps), never in both.
 */
export function LauncherTabs({ localAppActions }: { localAppActions?: Ref<HTMLDivElement> }) {
  const gt = useGT();
  const { active, tabs, library, panel, sideChat, styleWorkspace, pickerOpen } = useLibrary();
  const router = useRouter();
  const thread = useThreadRouteTarget();
  const launcher = useLauncherPreview();
  const owner = launcher && thread ? threadAppKeyForRoute(thread) : null;
  const owned = useLauncherThreads((threads) => (owner ? threads.get(owner) : undefined));
  const path = useLocation({ select: (location) => location.pathname });
  const index = useLocation({ select: isLauncherIndex });
  const selected = useWorkspaceApp();
  const cache = useWorkspaceAppCache();
  const installed = useInstalledWorkspaceAppEntries();
  const appMode = useWorkspaceAppMode();
  const activeTab = !selected ? tabs.find((t) => t.app.id === active) : undefined;
  const current = activeTab?.app;

  const selectedKey = selected ? shellAppKey(selected) : current?.id;
  const figcraft = useFigcraftTabs();
  const activeDocument =
    selectedKey === "figcraft" ? figcraft?.documents.find((doc) => doc.active)?.id : undefined;
  const selectedTab = activeDocument ?? selectedKey;
  const strip = useRef<HTMLDivElement>(null);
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
    setPickerOpen(true);
  }
  function bindShortcuts(node: HTMLElement | null) {
    if (!node) return;
    // Reuse the thread navigation bindings only when the window has app tabs.
    // The rendered order includes workspace guests and individual FigCraft documents.
    const commands: CommandHandlers = {};
    const cleanups: Array<() => void> = [];
    if (ordered.length) {
      for (const command of APP_TAB_NAVIGATION_COMMANDS) {
        const activate = () => {
          const buttons = Array.from(
            node.querySelectorAll<HTMLButtonElement>("[data-launcher-tab-target]"),
          );
          if (!buttons.length) return;
          const activeIndex = buttons.findIndex((button) => button.hasAttribute("aria-current"));
          const jump = threadJumpIndexFromCommand(command);
          if (jump !== null) {
            buttons.at(jump === 8 ? -1 : jump)?.click();
            return;
          }
          const next =
            command === "thread.next"
              ? (activeIndex + 1) % buttons.length
              : (activeIndex <= 0 ? buttons.length : activeIndex) - 1;
          buttons[next]?.click();
        };
        commands[command] = (event) => {
          event.preventDefault();
          event.stopPropagation();
          if (!event.repeat) activate();
        };
        cleanups.push(registerMenuAction(command, activate));
      }
    }
    const releaseTabs = registerCommands(commands, {
      capture: true,
      when: (event) => event.metaKey || event.ctrlKey,
    });
    const unregister = registerCommands({
      "workspaceApp.newTab": (event) => {
        event.preventDefault();
        event.stopPropagation();
        if (!event.repeat) newTab();
      },
    });
    const unsubscribe = registerMenuAction("workspaceApp.newTab", newTab);
    return () => {
      releaseTabs();
      for (const cleanup of cleanups) cleanup();
      unregister();
      unsubscribe();
    };
  }
  const chatVisible = selected ? appMode === "panel" : panel === "chat";
  const chatLabel = chatVisible ? gt("Hide chat") : gt("Chat");
  const supportsChat = current !== undefined && !isLocalApp(current);
  const supportsMods =
    supportsChat &&
    activeTab &&
    !activeTab.photo &&
    (current.id === "t3" ||
      supportsCanvasRecipes(current.id) ||
      canMatchTheme(activeTab) ||
      (hasSource && isSourceEditableEditor(current.id)) ||
      (current.web &&
        (hasSource || current.id === "figcraft") &&
        activeTab.url === window.location.protocol + "//" + current.id + ".artcraft.invalid/"));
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
        reportWorkspaceAppError(gt("Could not open {name}.", { name: app.displayName })),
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
  function tabKey(app: ArtcraftApp | ShellAppEntry): LauncherTabKey {
    return "appId" in app ? `workspace:${shellAppKey(app)}` : `editor:${app.id}`;
  }
  async function close(app: ArtcraftApp | ShellAppEntry, confirmed = false) {
    if (owner && owned) {
      const key = tabKey(app);
      const shared = tabUsedElsewhere(owner, key);
      if (
        !shared &&
        !confirmed &&
        !("appId" in app) &&
        !(await requestConfirmDialog(
          gt("Close {name}? Save your work first. Unsaved changes may be lost.", {
            name: app.name,
          }),
        ))
      )
        return;
      if (!shared) {
        if ("appId" in app) {
          if (!(await closeWorkspaceAppTab(app))) return;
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
    if (
      !(await requestConfirmDialog(
        gt("Close {name}? Save your work first. Unsaved changes may be lost.", { name: app.name }),
      ))
    )
      return;
    closeEditor(app.id);
    if (app === current && !index) void router.navigate({ to: "/", search: {} });
  }
  type Tab = { app: ArtcraftApp | ShellAppEntry; doc?: FigcraftDocument };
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
    const items: ContextMenuItem<Action>[] = [{ id: "new-tab", label: gt("New tab") }];
    if (target.doc)
      items.push(
        { id: "new-file", label: gt("New file") },
        { id: "duplicate", label: gt("Duplicate") },
      );
    items.push(
      { id: "close", label: gt("Close tab") },
      { id: "others", label: gt("Close others"), disabled: ordered.length === 1 },
      { id: "right", label: gt("Close to the right"), disabled: !right.length },
      { id: "all", label: gt("Close all") },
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
    // Ask before retiring any tabs. Workspace guests and individual documents
    // still have their own veto, including edits made while this menu was open.
    if (
      closing.some(({ app, doc }) => !doc && !("appId" in app)) &&
      !(await requestConfirmDialog(
        gt("Close these tabs? Save your work first. Unsaved changes may be lost."),
      ))
    )
      return;
    for (const item of closing) {
      if (owned || item.doc || "appId" in item.app) await closeTab(item, true);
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
      ? app.displayName
      : doc && figcraft?.documents.length !== 1
        ? doc.name
        : app.name;
    const id = workspace ? shellAppKey(app) : app.id;
    const focused = !pickerOpen && selectedKey === id && (!doc || doc.active);
    const trigger = (
      <button
        type="button"
        onClick={() => {
          if (selectedKey !== id) switchTo(app);
          else if (pickerOpen) setPickerOpen(false);
          if (doc) figcraft?.send({ action: "switch", id: doc.id });
        }}
        aria-label={doc ? name : undefined}
        aria-description={doc?.name}
        onKeyDown={openContextMenuFromKeyboard}
        data-launcher-tab-target=""
        aria-current={focused ? "page" : undefined}
        className="flex h-full items-center gap-2 rounded-md px-1.5 text-ui font-medium"
      >
        <AppTile app={app} small />
        <span className="max-w-36 truncate">{name}</span>
        {doc?.dirty && (
          <span
            aria-label={gt("Unsaved changes")}
            role="img"
            className="size-1.5 rounded-full bg-current"
          />
        )}
      </button>
    );
    return (
      <div
        onContextMenu={(event) => void showMenu(event, item)}
        key={doc ? `${id}-${doc.id}` : id}
        className={cn(
          "group/tab flex h-8 shrink-0 items-center rounded-lg border border-transparent px-1 text-sm",
          focused
            ? "border-border/70 bg-background shadow-xs"
            : "text-muted-foreground hover:bg-hover hover:text-foreground",
        )}
      >
        {workspace && focused ? (
          <AppPaneMoreMenu entry={app} mode={appMode} tab={trigger} />
        ) : (
          trigger
        )}
        {!doc || focused ? (
          <span className="flex pointer-fine:opacity-0 group-hover/tab:opacity-100 has-[:focus-visible]:opacity-100">
            <Button
              variant="ghost"
              size="icon-xs"
              aria-label={gt("Close {name}", { name })}
              className="size-5"
              onClick={() => void closeTab(item)}
            >
              <XIcon className="size-3.5" />
            </Button>
          </span>
        ) : null}
      </div>
    );
  }
  // The shell cache is in recency order. Keep tabs in a stable position as focus changes.
  const apps = cache.filter((item) => item.lastUsed > 0).map((item) => item.entry);
  if (selected && !apps.some((entry) => shellAppKey(entry) === selectedKey)) apps.push(selected);
  apps.sort((a, b) => a.displayName.localeCompare(b.displayName));
  const available = [...apps, ...tabs.map(({ app }) => app)];
  // A restored background tab has no mounted guest until it is selected.
  const visible =
    owned && !styleWorkspace
      ? owned.tabs.flatMap((key) => {
          const app =
            available.find((candidate) => tabKey(candidate) === key) ??
            installed.find((candidate) => tabKey(candidate) === key) ??
            editors.find(
              (candidate) => tabKey(candidate) === key && library.installed[candidate.id],
            );
          return app ? [app] : [];
        })
      : available.filter(
          (app) =>
            !owner || tabKey(app) === (selected ? tabKey(selected) : current && tabKey(current)),
        );
  const ordered: Tab[] = [];
  for (const app of visible) {
    if (!("appId" in app) && app.id === "figcraft" && figcraft)
      ordered.push(...figcraft.documents.map((doc) => ({ app, doc })));
    else ordered.push({ app });
  }
  return (
    <nav
      ref={bindShortcuts}
      aria-label={gt("Open apps")}
      className={cn(
        "drag-region @container flex bg-sidebar h-(--workspace-topbar-height) min-w-0 shrink-0 items-center gap-1 border-b border-border px-2 wco:pr-(--workspace-native-controls-inset)",
        // With the chat hidden this header is the first visible column, so it clears the sidebar toggle.
        !chatVisible && COLLAPSED_SIDEBAR_TITLEBAR_INSET_CLASS,
      )}
    >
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
        {ordered.map(tab)}
      </div>
      <Tooltip>
        <TooltipTrigger
          render={
            <Button
              variant={pickerOpen ? "secondary" : "ghost"}
              size="icon-sm"
              aria-label={gt("New tab")}
              aria-expanded={pickerOpen}
              onClick={newTab}
            />
          }
        >
          <PlusIcon />
        </TooltipTrigger>
        <TooltipPopup>{gt("New tab")}</TooltipPopup>
      </Tooltip>
      <div className="min-w-3 flex-1 [-webkit-app-region:drag]" />
      {current && <AppWindowMenu appId={current.id} />}
      {selected && !pickerOpen && <WorkspaceModsButton key={selectedKey} app={selected} />}
      {supportsMods && (
        <Tooltip>
          <TooltipTrigger
            render={
              <Button
                size="icon-sm"
                variant={drawer ? "secondary" : "ghost"}
                aria-label={gt("Mods")}
                aria-expanded={drawer}
                onClick={toggleDrawer}
              />
            }
          >
            <PuzzleIcon />
          </TooltipTrigger>
          <TooltipPopup>{drawer ? gt("Close mods") : gt("Mods")}</TooltipPopup>
        </Tooltip>
      )}
      {current && isLocalApp(current) && !pickerOpen && (
        <div ref={localAppActions} className="contents" />
      )}
      {(selected || sideChat || supportsChat) && (
        <Tooltip>
          <TooltipTrigger
            render={
              <Button
                size="icon-sm"
                variant="ghost"
                aria-label={gt("Close app pane")}
                onClick={() => {
                  setPickerOpen(false);
                  if (owner) hideThreadTabs(owner);
                  // Tabs stay mounted; the chat takes the whole window until the pane is reopened.
                  if (selected) hideWorkspaceApp();
                  else {
                    if (!sideChat) toggleChat();
                    setAppPaneHidden(true);
                  }
                }}
              />
            }
          >
            <XIcon />
          </TooltipTrigger>
          <TooltipPopup>{gt("Close app pane")}</TooltipPopup>
        </Tooltip>
      )}
    </nav>
  );
}
