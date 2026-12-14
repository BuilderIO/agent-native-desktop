import {
  closeWorkspaceApp,
  hideWorkspaceApp,
  openWorkspaceApp,
  reportWorkspaceAppError,
  shellAppKey,
  useWorkspaceApp,
  useWorkspaceAppCache,
  type ShellAppEntry,
} from "@agent-native/shell";
import type { ArtcraftApp } from "@agent-native/shell/artcraftCatalog";
import { isSourceEditableEditor } from "@agent-native/shell/editorSources";
import { useLocation, useRouter } from "@tanstack/react-router";
import { useGT } from "gt-react";
import { FilePlus2Icon, MessagesSquareIcon, PlusIcon, PuzzleIcon, XIcon } from "lucide-react";
import { useLayoutEffect, useRef } from "react";
import brandArt from "../../../../../agent-native/brand/assets/icon-on-light.svg";
import { requestConfirmDialog } from "~/confirmDialog";
import { useNavigateToLauncher } from "~/hooks/useNavigateToLauncher";
import { isLauncherIndex } from "~/lib/appLauncher";
import { cn } from "~/lib/utils";
import { dispatchMenuAction } from "~/shortcuts/dispatcher";
import { getLastChatHref } from "../sidebar/mainAppLocation";
import { Button } from "../ui/button";
import { useSidebar } from "../ui/sidebar";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { useFigcraftTabs, type FigcraftDocument } from "./FigcraftTabs";
import {
  closeEditor,
  selectLauncherPage,
  supportsCanvasRecipes,
  canMatchTheme,
  isLocalApp,
  setEditor,
  toggleDrawer,
  toggleEditorChat,
  useLibrary,
} from "./library";
import { hasSource } from "./sourceClient";
import { AppTile } from "./StoreArt";

const brand = "Agent Native";
export function LauncherTabs() {
  const gt = useGT();
  const { active, tabs, panel, sideChat } = useLibrary();
  const router = useRouter();
  const home = useNavigateToLauncher();
  const index = useLocation({ select: isLauncherIndex });
  const selected = useWorkspaceApp();
  const cache = useWorkspaceAppCache();
  const { setOpen, isMobile, setOpenMobile } = useSidebar();
  const activeTab =
    !selected && (index || sideChat) ? tabs.find((t) => t.app.id === active) : undefined;
  const current = activeTab?.app;
  const atHome = index && !current && !selected;
  const atChats = !index && !current && !selected;
  const selectedKey = selected ? shellAppKey(selected) : current?.id;
  const figcraft = useFigcraftTabs();
  const activeDocument =
    selectedKey === "figcraft" ? figcraft?.documents.find((doc) => doc.active)?.id : undefined;
  const selectedTab = activeDocument ?? selectedKey;
  const strip = useRef<HTMLDivElement>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reveal the selected app in an overflowing native title bar
  useLayoutEffect(() => {
    if (selectedTab === undefined) return;
    strip.current
      ?.querySelector('[aria-current="page"]')
      ?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [selectedTab]);
  function chats() {
    if (isMobile) setOpenMobile(true);
    else setOpen(true);
    if (atChats) return;
    hideWorkspaceApp();
    setEditor(null);
    const href = getLastChatHref();
    if (href) void router.navigate({ href });
    else dispatchMenuAction("chat.new");
  }
  const chatVisible = panel === "chat";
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
  function toggleChat() {
    if (!current) return;
    if (sideChat) return toggleEditorChat();
    setEditor(current.id, true);
    dispatchMenuAction("chat.new");
  }
  function switchTo(app: ArtcraftApp | ShellAppEntry) {
    if ("appId" in app) {
      setEditor(null);
      void openWorkspaceApp(app, "fullPage", { persist: false }).catch(() =>
        reportWorkspaceAppError(gt("Could not open {name}.", { name: app.displayName })),
      );
    } else {
      hideWorkspaceApp();
      setEditor(app.id);
      if (!index) void router.navigate({ to: "/", search: {} });
    }
  }
  async function close(app: ArtcraftApp | ShellAppEntry) {
    if ("appId" in app) {
      await closeWorkspaceApp();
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
  function tab(app: ArtcraftApp | ShellAppEntry, doc?: FigcraftDocument) {
    const workspace = "appId" in app;
    const name = workspace
      ? app.displayName
      : doc && figcraft?.documents.length !== 1
        ? doc.name
        : app.name;
    const id = workspace ? shellAppKey(app) : app.id;
    const focused = selectedKey === id && (!doc || doc.active);
    return (
      <div
        key={doc ? `${id}-${doc.id}` : id}
        className={cn(
          "group/tab flex h-8 shrink-0 items-center rounded-lg border border-transparent px-1 text-sm",
          focused
            ? "border-border/70 bg-background shadow-xs"
            : "text-muted-foreground hover:bg-hover hover:text-foreground",
        )}
      >
        <button
          type="button"
          onClick={() => {
            if (selectedKey !== id) switchTo(app);
            if (doc) figcraft?.send({ action: "switch", id: doc.id });
          }}
          aria-label={doc ? name : undefined}
          aria-description={doc?.name}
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
        {focused ? (
          <Button
            variant="ghost"
            size="icon-xs"
            aria-label={gt("Close {name}", { name })}
            className="size-5"
            onClick={() => {
              if (!doc) return void close(app);
              if (selectedKey !== id) switchTo(app);
              figcraft?.send({ action: "close", id: doc.id });
            }}
          >
            <XIcon className="size-3.5" />
          </Button>
        ) : null}
      </div>
    );
  }
  // The shell cache is in recency order. Keep tabs in a stable position as focus changes.
  const apps = cache.filter((item) => item.lastUsed > 0).map((item) => item.entry);
  if (selected && !apps.some((entry) => shellAppKey(entry) === selectedKey)) apps.push(selected);
  apps.sort((a, b) => a.displayName.localeCompare(b.displayName));
  return (
    <nav
      aria-label={gt("Open apps")}
      className="group/launcher-tabs drag-region absolute inset-x-0 top-0 z-40 flex h-(--launcher-bar) min-w-0 items-center gap-1 border-b bg-sidebar pl-(--launcher-controls-left) pr-(--workspace-controls-right)"
    >
      <Button
        size="icon-sm"
        variant="ghost"
        title={gt("Home", { $context: "the home screen" })}
        aria-label={gt("Home", { $context: "the home screen" })}
        aria-current={atHome ? "page" : undefined}
        onClick={() => {
          selectLauncherPage("home");
          void home();
        }}
      >
        <img alt={brand} src={brandArt} className="w-6 dark:invert" />
      </Button>
      {supportsChat && (current.id !== "t3" || sideChat) && (
        <Tooltip>
          <TooltipTrigger
            render={
              <Button
                size="icon-sm"
                variant={chatVisible ? "secondary" : "ghost"}
                aria-expanded={chatVisible}
                aria-label={chatVisible ? gt("Hide chat") : gt("Chat")}
                onClick={toggleChat}
              />
            }
          >
            <MessagesSquareIcon />
          </TooltipTrigger>
          <TooltipPopup>
            {chatVisible
              ? gt("Hide chat")
              : gt("Chat alongside the editor. Canvas contents are not shared.")}
          </TooltipPopup>
        </Tooltip>
      )}
      {!supportsChat && (current || selected) && (
        <Button
          size="icon-sm"
          variant={atChats ? "secondary" : "ghost"}
          title={gt("Chats")}
          aria-label={gt("Chats")}
          aria-current={atChats ? "page" : undefined}
          onClick={chats}
        >
          <MessagesSquareIcon />
        </Button>
      )}
      <div className="mx-1 h-5 border-l" />
      <div
        ref={strip}
        className="flex min-w-0 items-center gap-1 overflow-x-auto px-0.5 py-1 [scrollbar-width:none]"
      >
        {apps.map((app) => tab(app))}
        {tabs.map(({ app }) =>
          app.id === "figcraft" && figcraft
            ? figcraft.documents.map((doc) => tab(app, doc))
            : tab(app),
        )}
      </div>
      {current?.id === "figcraft" && figcraft && (
        <Button
          size="icon-sm"
          variant="ghost"
          title={gt("New file")}
          aria-label={gt("New file")}
          onClick={() => figcraft.send({ action: "new" })}
        >
          <FilePlus2Icon />
        </Button>
      )}
      <span className="shrink-0 transition-opacity pointer-fine:opacity-0 group-hover/launcher-tabs:opacity-100 group-focus-within/launcher-tabs:opacity-100 motion-reduce:transition-none">
        <Tooltip>
          <TooltipTrigger
            render={
              <Button
                variant="ghost"
                size="icon-sm"
                aria-label={gt("New tab")}
                onClick={() => {
                  selectLauncherPage("home");
                  void home();
                }}
              />
            }
          >
            <PlusIcon />
          </TooltipTrigger>
          <TooltipPopup>{gt("New tab")}</TooltipPopup>
        </Tooltip>
      </span>
      <div className="min-w-3 flex-1 [-webkit-app-region:drag]" />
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
    </nav>
  );
}
