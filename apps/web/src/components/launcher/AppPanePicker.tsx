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
import { useEffect, useRef, useState } from "react";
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
  useLibrary,
  type LocalApp,
} from "./library";
import { requestSideTool, useOfferedSideTools, type SideToolId } from "./sideTools";
import { AppTile } from "./StoreArt";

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
const nameOf = (app: App) => ("appId" in app ? app.displayName : app.name);

/** What the "+" tab shows in the right pane: the person's apps, then the tools that need no app. */
export function AppPanePicker({ onDismiss }: { readonly onDismiss: () => void }) {
  const gt = useGT();
  const router = useRouter();
  const index = useLocation({ select: isLauncherIndex });
  const thread = useThreadRouteTarget();
  const sideTools = useOfferedSideTools();
  const entries = useWorkspaceAppEntries();
  const { library, styleWorkspace } = useLibrary();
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

  function launch(app: App) {
    // Keep the conversation beside the app, as the app tabs do.
    const follow = thread !== null && !styleWorkspace;
    if ("appId" in app) {
      recordLaunch(app.profileId);
      setEditor(null);
      void openWorkspaceApp(app, follow ? "panel" : "fullPage", { persist: false }).catch(() =>
        reportWorkspaceAppError(gt("Could not open {name}.", { name: app.displayName })),
      );
    } else {
      hideWorkspaceApp();
      if (isLocalApp(app)) {
        void openLocalApp(app);
        if (!index) void router.navigate({ to: "/", search: {} });
      } else {
        void acquire(app, "open").then(() => {
          if (follow && activeEditor() === app.id) setEditor(app.id, true);
        });
        if (!follow && !index) void router.navigate({ to: "/", search: {} });
      }
    }
    setPickerOpen(false);
    onDismiss();
  }

  function openSideTool(tool: SideToolId) {
    // The thread's own right panel takes the tool, so the chat leaves the app pane first.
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
      data-testid="app-pane-picker"
      className="flex h-full min-h-0 w-full min-w-0 flex-col items-center overflow-y-auto bg-background px-4 py-10 scrollbar-gutter-both"
      onKeyDown={(event) => {
        if (event.key !== "Escape" || event.defaultPrevented) return;
        event.preventDefault();
        event.stopPropagation();
        if (opener.current instanceof HTMLElement) opener.current.focus({ preventScroll: true });
        onDismiss();
      }}
    >
      <div className="flex w-full max-w-xl flex-col gap-6">
        <h2 className="text-center text-lg font-medium text-foreground">{gt("Open an app")}</h2>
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
                    onClick={() => launch(app)}
                  >
                    <AppTile app={app} />
                    <span className="w-full truncate">{nameOf(app)}</span>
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
