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
import { useLocation, useRouter } from "@tanstack/react-router";
import { T, useGT } from "gt-react";
import { MessagesSquareIcon, PanelLeftIcon, PlusIcon, PuzzleIcon, XIcon } from "lucide-react";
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
import { closeEditor, setEditor, toggleDrawer, useLibrary } from "./library";
import { AppTile } from "./StoreArt";

const brand = "Agent Native";
export function LauncherTabs() {
  const gt = useGT();
  const { active, tabs, drawer, sideChat } = useLibrary();
  const router = useRouter();
  const home = useNavigateToLauncher();
  const index = useLocation({ select: isLauncherIndex });
  const selected = useWorkspaceApp();
  const cache = useWorkspaceAppCache();
  const { setOpen, isMobile, setOpenMobile } = useSidebar();
  const current =
    !selected && (index || sideChat) ? tabs.find((t) => t.app.id === active)?.app : undefined;
  const atHome = index && !current && !selected;
  const creating = sideChat && !active;
  const atChats = !index && !current && !selected && !creating;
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
  function toggleChat() {
    if (!current) return;
    setEditor(current.id, !sideChat);
    if (sideChat) void router.navigate({ to: "/", search: {} });
    else dispatchMenuAction("chat.new");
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
        {!workspace || focused ? (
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
      className="drag-region absolute inset-x-0 top-0 z-40 flex h-(--launcher-bar) min-w-0 items-center gap-1 border-b bg-sidebar pl-(--workspace-controls-left) pr-3 wco:pr-(--workspace-native-controls-inset)"
    >
      <Button
        size="icon-sm"
        variant="ghost"
        title={gt("Home", { $context: "the home screen" })}
        aria-label={gt("Home", { $context: "the home screen" })}
        aria-current={atHome ? "page" : undefined}
        onClick={() => void home()}
      >
        <img alt={brand} src={brandArt} className="w-6 dark:invert" />
      </Button>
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
      <div className="mx-1 h-5 border-l" />
      <div
        ref={strip}
        className="flex min-w-0 items-center gap-1 overflow-x-auto px-0.5 py-1 [scrollbar-width:none]"
      >
        {creating ? (
          <div className="flex h-8 items-center gap-2 rounded-lg border bg-background px-2 text-ui font-medium shadow-xs">
            <PlusIcon className="size-4" />
            {gt("New app")}
            <Button
              size="icon-xs"
              variant="ghost"
              aria-label={gt("Close")}
              onClick={() => void home()}
            >
              <XIcon className="size-3.5" />
            </Button>
          </div>
        ) : null}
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
          <PlusIcon />
        </Button>
      )}
      <div className="min-w-3 flex-1 [-webkit-app-region:drag]" />
      {current ? (
        <>
          <Button
            size="sm"
            variant={drawer ? "secondary" : "ghost"}
            aria-label={gt("Mods")}
            aria-expanded={drawer}
            onClick={toggleDrawer}
          >
            <PuzzleIcon />
            <span className="max-sm:hidden">
              <T>Mods</T>
            </span>
          </Button>
          {current.id !== "t3" || sideChat ? (
            <Tooltip>
              <TooltipTrigger
                render={
                  <Button
                    size="sm"
                    variant={sideChat ? "secondary" : "outline"}
                    aria-label={sideChat ? gt("Hide chat") : gt("Chat")}
                    onClick={toggleChat}
                  />
                }
              >
                <PanelLeftIcon />
                <span className="max-sm:hidden">{sideChat ? <T>Hide chat</T> : <T>Chat</T>}</span>
              </TooltipTrigger>
              <TooltipPopup>
                {gt("Chat alongside the editor. Canvas contents are not shared.")}
              </TooltipPopup>
            </Tooltip>
          ) : null}
        </>
      ) : null}
    </nav>
  );
}
