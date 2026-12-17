import { workspaceAppName } from "@agent-native/shell/appNames";
import {
  hideWorkspaceApp,
  openWorkspaceApp,
  reportWorkspaceAppError,
  useWorkspaceAppEntries,
  type ShellAppEntry,
} from "@agent-native/shell";
import type { ArtcraftApp } from "@agent-native/shell/artcraftCatalog";
import { useLocation, useRouter } from "@tanstack/react-router";
import { useGT } from "gt-react";
import { Globe2, MessagesSquare, Smartphone, TerminalSquare, type LucideIcon } from "lucide-react";
import { lazy, Suspense, useEffect, useRef, useState } from "react";
import { threadAppKeyForRoute } from "~/appChatStore";
import { hideThreadTabs } from "~/launcherThreadTabs";
import { useThreadRouteTarget } from "~/hooks/useThreadRouteTarget";
import { isLauncherIndex } from "~/lib/appLauncher";
import { hasSource } from "./sourceClient";
import {
  acquire,
  activeEditor,
  editors,
  isLocalApp,
  openLocalApp,
  readLocalApps,
  recordLaunch,
  setEditor,
  setAppPaneHidden,
  setPickerOpen,
  toggleEditorChat,
  useLibrary,
  type LocalApp,
} from "./library";
import { requestSideTool, useOfferedSideTools, type SideToolId } from "./sideTools";
import { LaunchTile } from "./LaunchTile";
import { Button } from "../ui/button";
import { splitLauncherError } from "./launcherError";
import { useWorkspaceApp, useWorkspaceAppMode } from "@agent-native/shell";

type App = ArtcraftApp | ShellAppEntry;

const AppPaneMods = lazy(async () => ({ default: (await import("./AppPaneMods")).AppPaneMods }));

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

/** What the "+" tab shows in the right pane: apps, mods for the adjacent tab, then standalone tools. */
export function AppPanePicker({ onDismiss }: { readonly onDismiss: () => void }) {
  const gt = useGT();
  const router = useRouter();
  const index = useLocation({ select: isLauncherIndex });
  const thread = useThreadRouteTarget();
  const sideTools = useOfferedSideTools();
  const entries = useWorkspaceAppEntries();
  const { library, styleWorkspace, sideChat, panel, busy, error } = useLibrary();
  const workspace = useWorkspaceApp();
  const mode = useWorkspaceAppMode();
  const [opening, setOpening] = useState<App | null>(null);
  const [localApps, setLocalApps] = useState<LocalApp[]>([]);
  const [showAll, setShowAll] = useState(false);
  const opener = useRef<Element | null>(null);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reads the apps on disk, an async source outside React, and drops the result on unmount
  useEffect(() => {
    if (!hasSource) return;
    let live = true;
    void readLocalApps().then(
      (apps) => {
        if (live) setLocalApps(apps);
      },
      () => {},
    );
    return () => {
      live = false;
    };
  }, []);

  // Focus lands on the first app when the pane opens; Escape hands it back to where it came from.
  const focusFirst = (node: HTMLButtonElement | null) => {
    if (!node || opener.current) return;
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
  const apps: App[] = [
    ...localApps,
    ...editors.filter((app) => library.installed[app.id]),
    ...entries.filter((entry) => entry.appId !== "browser"),
  ].toSorted((a, b) => rank(a) - rank(b));
  const shown = showAll ? apps : apps.slice(0, INITIAL_COUNT);

  async function launch(app: App, retry = false) {
    if (busy || (opening && "appId" in opening)) return;
    const follow = thread !== null && !styleWorkspace;
    const collapsed = workspace ? mode === "fullPage" : sideChat && panel !== "chat";
    setOpening(app);
    if ("appId" in app) {
      recordLaunch(app.profileId);
      const result = await openWorkspaceApp(app, follow && !collapsed ? "panel" : "fullPage", {
        persist: false,
      }).catch(() => {
        reportWorkspaceAppError(gt("Could not open {name}.", { name: workspaceAppName(app) }));
        return null;
      });
      setOpening(null);
      if (result === null) return;
      setEditor(null);
    } else {
      if (isLocalApp(app)) await openLocalApp(app);
      else await acquire(app, "open", undefined, retry);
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

  return (
    <section
      aria-label={gt("Open an app")}
      aria-keyshortcuts="Escape"
      data-testid="app-pane-picker"
      className="flex h-full min-h-0 w-full min-w-0 flex-col items-center overflow-y-auto bg-background px-4 py-10 scrollbar-gutter-both"
      onKeyDown={(event) => {
        // A nested mod detail or gallery handles Escape first.
        if (
          event.key !== "Escape" ||
          event.defaultPrevented ||
          !event.currentTarget.contains(event.target as Node)
        )
          return;
        event.preventDefault();
        event.stopPropagation();
        if (opener.current instanceof HTMLElement) opener.current.focus({ preventScroll: true });
        onDismiss();
      }}
    >
      <div className="flex w-full max-w-xl flex-col gap-6">
        <h2 className="text-center text-lg font-medium text-foreground">{gt("Open an app")}</h2>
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
        {apps.length > 0 ? (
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
            {apps.length > INITIAL_COUNT ? (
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
        <Suspense fallback={null}>
          <AppPaneMods />
        </Suspense>
        {sideTools.length > 0 ? (
          <ul
            role="list"
            aria-label={gt("Tools")}
            className="divide-y overflow-hidden rounded-(--control-radius) border"
          >
            {sideTools.map((tool, position) => {
              const Icon = SIDE_TOOL_ICONS[tool];
              return (
                <li key={tool}>
                  <button
                    type="button"
                    ref={apps.length === 0 && position === 0 ? focusFirst : undefined}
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
