import { workspaceAppName } from "@agent-native/shell/appNames";
import {
  hideWorkspaceApp,
  openWorkspaceApp,
  reportWorkspaceAppError,
  type ShellAppEntry,
} from "@agent-native/shell";
import type { ArtcraftApp } from "@agent-native/shell/artcraftCatalog";
import { useLocation, useRouter } from "@tanstack/react-router";
import { useGT } from "gt-react";
import {
  Globe2,
  MessagesSquare,
  PuzzleIcon,
  Smartphone,
  TerminalSquare,
  type LucideIcon,
} from "lucide-react";
import { useRef, useState } from "react";
import { threadAppKeyForRoute } from "~/appChatStore";
import { hideThreadTabs } from "~/launcherThreadTabs";
import { useThreadRouteTarget } from "~/hooks/useThreadRouteTarget";
import { cn } from "~/lib/utils";
import { isLauncherIndex } from "~/lib/appLauncher";
import { useInstalledApps } from "./useStorePreview";
import {
  acquire,
  activeEditor,
  isLocalApp,
  openLocalApp,
  recordLaunch,
  isChatShown,
  setEditor,
  setAppPaneHidden,
  setPickerOpen,
  toggleEditorChat,
  useLibrary,
} from "./library";
import { requestSideTool, useOfferedSideTools, type SideToolId } from "./sideTools";
import { LaunchTile } from "./LaunchTile";
import { Input } from "../ui/input";
import { Button } from "../ui/button";
import { splitLauncherError } from "./launcherError";
import { useWorkspaceApp, useWorkspaceAppMode } from "@agent-native/shell";

type App = ArtcraftApp | ShellAppEntry;

const INITIAL_COUNT = 8;
const FIRST_APPS = ["clips", "design", "mail", "calendar"];
const tile =
  "flex min-w-0 cursor-pointer flex-col items-center gap-2 rounded-(--control-radius) px-2 py-3 text-center text-sm text-foreground outline-none transition-colors hover:bg-accent focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring";

const SIDE_TOOL_ICONS: Record<SideToolId, LucideIcon> = {
  browser: Globe2,
  terminal: TerminalSquare,
  "side-chat": MessagesSquare,
  device: Smartphone,
};

const keyOf = (app: App) => ("appId" in app ? app.profileId : app.id);
const nameOf = (app: App) => ("appId" in app ? workspaceAppName(app) : app.name);

/** The same app grid opens installed apps below the composer and picks tabs in the app pane. */
export function AppPanePicker({
  onDismiss = () => undefined,
  installedApps,
  appsOnly,
  modsAction,
}:
  | {
      readonly onDismiss: () => void;
      readonly installedApps?: never;
      readonly appsOnly?: boolean;
      readonly modsAction?: { readonly name: string; readonly open: () => void } | undefined;
    }
  | {
      readonly installedApps: readonly App[];
      readonly onDismiss?: never;
      readonly appsOnly?: never;
      readonly modsAction?: never;
    }) {
  const gt = useGT();
  const router = useRouter();
  const index = useLocation({ select: isLauncherIndex });
  const thread = useThreadRouteTarget();
  const sideTools = useOfferedSideTools();
  const { library, styleWorkspace, sideChat, panel, modsBesideChat, busy, error } = useLibrary();
  const workspace = useWorkspaceApp();
  const mode = useWorkspaceAppMode();
  const [opening, setOpening] = useState<App | null>(null);
  const { installedApps: paneApps } = useInstalledApps(!installedApps);
  const [showAll, setShowAll] = useState(false);
  const [query, setQuery] = useState("");
  const search = useRef<HTMLInputElement>(null);
  const opener = useRef<Element | null>(null);

  // An empty picker needs focus too, so Escape can return to the opener.
  const focusFirst = (node: HTMLElement | null) => {
    if (!node || opener.current || installedApps) return;
    opener.current = document.activeElement;
    node.focus({ preventScroll: true });
  };

  const rank = (app: App) => {
    const pin = library.pins.indexOf(keyOf(app));
    if (pin >= 0) return pin;
    const recent = library.recent.indexOf(keyOf(app));
    if (recent >= 0) return 1000 + recent;
    const first = "appId" in app ? FIRST_APPS.indexOf(app.appId) : -1;
    return 2000 + (first < 0 ? FIRST_APPS.length : first);
  };
  const apps: App[] = (installedApps ?? paneApps).toSorted((a, b) => rank(a) - rank(b));
  const filter = query.trim().toLocaleLowerCase();
  const matches = (name: string) => name.toLocaleLowerCase().includes(filter);
  const shown = filter
    ? apps.filter((app) => matches(nameOf(app)))
    : showAll
      ? apps
      : apps.slice(0, INITIAL_COUNT);

  async function launch(app: App, retry = false) {
    if (busy || (opening && "appId" in opening)) return;
    const follow = thread !== null && !styleWorkspace;
    const collapsed = workspace
      ? mode === "fullPage"
      : sideChat && !isChatShown({ panel, modsBesideChat });
    setOpening(app);
    if ("appId" in app) {
      const result = await openWorkspaceApp(app, follow && !collapsed ? "panel" : "fullPage", {
        persist: false,
      }).catch(() => {
        reportWorkspaceAppError(gt("Could not open {name}.", { name: workspaceAppName(app) }));
        return null;
      });
      setOpening(null);
      if (result === null) return;
      recordLaunch(app);
      setEditor(null);
    } else {
      if (isLocalApp(app)) {
        const launched = await openLocalApp(app);
        if (app.cliMods) {
          setOpening(null);
          if (launched) {
            setPickerOpen(false);
            onDismiss();
          }
          return;
        }
      } else await acquire(app, "open", undefined, retry);
      if (activeEditor() !== app.id) return;
      hideWorkspaceApp();
      if (follow) {
        setEditor(app.id, true);
        if (collapsed) toggleEditorChat();
      } else if (!index) void router.navigate({ to: "/", search: {} });
    }
    setPickerOpen(false);
    onDismiss();
  }

  function openSideTool(tool: SideToolId) {
    // The thread's own right panel takes the tool, so the chat leaves the app pane first.
    const owner = thread && threadAppKeyForRoute(thread);
    if (owner) hideThreadTabs(owner);
    hideWorkspaceApp();
    if (activeEditor()) setAppPaneHidden(true);
    setPickerOpen(false);
    requestSideTool(tool);
    onDismiss();
  }

  const sideToolLabels: Record<SideToolId, string> = {
    browser: gt("Browser"),
    terminal: gt("Terminal"),
    "side-chat": gt("Side chat"),
    device: gt("Device"),
  };

  const tools =
    installedApps || appsOnly ? [] : sideTools.filter((tool) => matches(sideToolLabels[tool]));
  const modsLabel = modsAction ? gt("{name} mods", { name: modsAction.name }) : "";
  const showModsAction = !installedApps && !appsOnly && !!modsAction && matches(modsLabel);
  const hasResults = shown.length + tools.length + Number(showModsAction) > 0;

  return (
    <section
      aria-label={installedApps ? gt("My Apps") : gt("Open an app")}
      aria-keyshortcuts={installedApps ? undefined : "Escape"}
      data-testid={installedApps ? undefined : "app-pane-picker"}
      className={cn(
        "scrollbar-gutter-both",
        installedApps
          ? "pointer-events-auto mt-6"
          : "flex h-full min-h-0 w-full min-w-0 flex-col items-center overflow-y-auto bg-background px-4 py-10",
      )}
      onKeyDown={(event) => {
        const input = search.current;
        if (
          !input ||
          event.defaultPrevented ||
          event.nativeEvent.isComposing ||
          !event.currentTarget.contains(event.target as Node)
        )
          return;
        if (event.key === "Escape") {
          event.preventDefault();
          event.stopPropagation();
          if (opener.current instanceof HTMLElement) opener.current.focus({ preventScroll: true });
          onDismiss();
          return;
        }
        if (event.metaKey || event.ctrlKey || event.altKey) return;
        const typing = event.target === input;
        if (!typing && (event.key.length === 1 || event.key === "Backspace")) {
          event.stopPropagation();
          input.focus();
          return;
        }
        const forward = event.key === "ArrowDown" || (!typing && event.key === "ArrowRight");
        const backward = event.key === "ArrowUp" || (!typing && event.key === "ArrowLeft");
        if (!forward && !backward && !(typing && event.key === "Enter")) return;
        event.preventDefault();
        event.stopPropagation();
        const results = Array.from(
          event.currentTarget.querySelectorAll<HTMLButtonElement>("[data-app-id], [data-tool-id]"),
        );
        const index = results.findIndex((result) => result === event.target);
        if (event.key === "Enter") results[0]?.click();
        else if (forward) (results[index + 1] ?? results[0])?.focus();
        else (results[index - 1] ?? results.at(-1))?.focus();
      }}
    >
      <div
        className={installedApps ? "flex flex-col gap-2" : "flex w-full max-w-xl flex-col gap-6"}
      >
        {installedApps ? (
          <h2 className="ps-2 text-lg font-semibold tracking-tight">{gt("My Apps")}</h2>
        ) : (
          <div className="text-center text-lg font-medium text-foreground [&_input]:text-center [&_input]:placeholder:text-foreground">
            <Input
              unstyled
              nativeInput
              ref={(node) => {
                search.current = node;
                if (shown.length + tools.length === 0) focusFirst(node);
              }}
              aria-label={appsOnly ? gt("Search apps") : gt("Search apps and tools")}
              placeholder={gt("Open an app")}
              autoComplete="off"
              spellCheck={false}
              value={query}
              onChange={(event) => setQuery(event.target.value)}
            />
          </div>
        )}
        {filter && !hasResults ? (
          <p role="status" className="text-center text-sm text-muted-foreground">
            {gt("No results found.")}
          </p>
        ) : null}
        {opening && error && !busy ? (
          <div
            role="alert"
            className="flex items-center justify-center gap-3 text-sm text-muted-foreground"
          >
            {splitLauncherError(error).summary}
            <Button size="sm" variant="outline" onClick={() => void launch(opening, true)}>
              {gt("Retry")}
            </Button>
          </div>
        ) : null}
        {shown.length > 0 ? (
          <div className="flex flex-col gap-2">
            <ul
              role="list"
              className="grid grid-cols-[repeat(auto-fill,minmax(7rem,1fr))] gap-1"
              aria-label={gt("Apps")}
            >
              {shown.map((app, position) => (
                <li key={keyOf(app)} className="min-w-0">
                  <button
                    type="button"
                    ref={position === 0 ? focusFirst : undefined}
                    data-app-id={keyOf(app)}
                    className={tile + " w-full"}
                    aria-disabled={!!busy || !!(opening && "appId" in opening)}
                    aria-busy={busy === keyOf(app) || (opening === app && "appId" in app)}
                    aria-label={nameOf(app)}
                    onClick={() => void launch(app)}
                  >
                    <LaunchTile
                      app={app}
                      pending={busy === keyOf(app) || (opening === app && "appId" in app)}
                    />
                    <span className="w-full line-clamp-2 text-balance [overflow-wrap:anywhere]">
                      {nameOf(app)}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
            {!filter && apps.length > INITIAL_COUNT ? (
              <button
                type="button"
                aria-expanded={showAll}
                className="cursor-pointer self-center rounded-(--control-radius) px-3 py-1.5 text-sm text-muted-foreground outline-none transition-colors hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                onClick={() => setShowAll(!showAll)}
              >
                {showAll ? gt("Show less") : gt("Show all ({count})", { count: apps.length })}
              </button>
            ) : null}
          </div>
        ) : null}
        {showModsAction || tools.length > 0 ? (
          <ul
            role="list"
            aria-label={gt("Tools")}
            className="divide-y overflow-hidden rounded-(--control-radius) border"
          >
            {showModsAction && modsAction ? (
              <li>
                <button
                  type="button"
                  data-tool-id="mods"
                  className="flex w-full cursor-pointer items-center gap-3 px-3 py-2.5 text-left text-sm text-foreground outline-none transition-colors hover:bg-accent focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                  onClick={() => {
                    onDismiss();
                    modsAction.open();
                  }}
                >
                  <PuzzleIcon
                    aria-hidden="true"
                    className="size-4 shrink-0 text-muted-foreground"
                  />
                  <span className="min-w-0 flex-1 truncate">{modsLabel}</span>
                </button>
              </li>
            ) : null}
            {tools.map((tool, position) => {
              const Icon = SIDE_TOOL_ICONS[tool];
              return (
                <li key={tool}>
                  <button
                    type="button"
                    ref={shown.length === 0 && position === 0 ? focusFirst : undefined}
                    data-tool-id={tool}
                    className="flex w-full cursor-pointer items-center gap-3 px-3 py-2.5 text-left text-sm text-foreground outline-none transition-colors hover:bg-accent focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                    onClick={() => openSideTool(tool)}
                  >
                    <Icon aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
                    <span className="min-w-0 flex-1 truncate">{sideToolLabels[tool]}</span>
                  </button>
                </li>
              );
            })}
          </ul>
        ) : null}
      </div>
    </section>
  );
}
