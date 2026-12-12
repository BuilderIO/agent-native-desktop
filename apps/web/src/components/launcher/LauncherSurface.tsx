import { lazy, Suspense, useState, type ReactNode } from "react";
import { useLocation, useRouter } from "@tanstack/react-router";
import { useGT, useMessages, T } from "gt-react";
import { ChevronLeftIcon, PanelRightIcon, PuzzleIcon, XIcon } from "lucide-react";
import { requestConfirmDialog } from "~/confirmDialog";
import { dispatchMenuAction } from "~/shortcuts/dispatcher";
import { isLauncherIndex, useLauncherPreview } from "~/lib/appLauncher";
import { cn } from "~/lib/utils";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { Button } from "../ui/button";
import { Switch } from "../ui/switch";
import { WorkspacePageHeader } from "../WorkspacePageHeader";
import { isElectron } from "~/env";
import { closeEditor, designMods, setEditor, toggleMod, useLibrary } from "./library";
const DesignMods = lazy(async () => ({
  default: (await import("./overlays/DesignMods")).DesignMods,
}));
const RecipeTools = lazy(async () => ({
  default: (await import("./overlays/DesignMods")).RecipeTools,
}));
export function LauncherSurface({ children }: { readonly children: ReactNode }) {
  const { tabs, active, sideChat, library } = useLibrary();
  const enabled = useLauncherPreview();
  const home = useLocation({ select: isLauncherIndex });
  const router = useRouter();
  const [drawer, setDrawer] = useState(false);
  const gt = useGT();
  const m = useMessages();
  const tab = tabs.find((t) => t.app.id === active);
  // Keep open editor frames mounted when switching layouts in Labs.
  if (tabs.length === 0) return children;
  const show = enabled && !!tab && (home || sideChat);
  function back() {
    setDrawer(false);
    setEditor(null);
    if (!home) void router.navigate({ to: "/" });
  }
  function chat() {
    if (!tab) return;
    setDrawer(false);
    setEditor(tab.app.id, !sideChat);
    if (sideChat) void router.navigate({ to: "/" });
    else dispatchMenuAction("chat.new");
  }
  async function close() {
    if (
      tab &&
      (await requestConfirmDialog(
        gt("Close {name}? Save your work first. Unsaved changes may be lost.", {
          name: tab.app.name,
        }),
      ))
    ) {
      closeEditor(tab.app.id);
      back();
    }
  }
  return (
    <div className="flex size-full min-h-0 min-w-0 flex-col overflow-hidden md:flex-row">
      <div
        className={cn(
          "min-h-0 min-w-0 flex-1",
          show && !sideChat && "hidden",
          // Keep fixed thread controls inside the chat pane.
          show && sideChat && "[contain:layout] md:max-w-[40%]",
        )}
        data-app-split-chat={show && sideChat ? "true" : undefined}
      >
        {children}
      </div>
      <section
        className={cn(
          "relative flex min-h-0 min-w-0 flex-1 flex-col bg-background",
          !show && "hidden",
        )}
        aria-label={gt("Editor")}
      >
        {show && isElectron && !sideChat ? <WorkspacePageHeader electron /> : null}
        {show && tab ? (
          <header className="flex flex-wrap items-center gap-2 border-b bg-sidebar/60 px-3 py-2">
            <Button variant="ghost" size="sm" onClick={back}>
              <ChevronLeftIcon />
              <T>Apps</T>
            </Button>
            <strong className="min-w-0 flex-1 truncate text-sm">{tab.app.name}</strong>
            <Button
              size="sm"
              variant={drawer ? "secondary" : "outline"}
              aria-expanded={drawer}
              onClick={() => setDrawer(!drawer)}
            >
              <PuzzleIcon />
              <T>Mods</T>
            </Button>
            <Tooltip>
              <TooltipTrigger
                render={
                  <Button size="sm" variant={sideChat ? "secondary" : "outline"} onClick={chat} />
                }
              >
                <PanelRightIcon />
                {sideChat ? <T>Hide chat</T> : <T>Chat</T>}
              </TooltipTrigger>
              <TooltipPopup>
                {gt("Chat alongside the editor. Canvas contents are not shared.")}
              </TooltipPopup>
            </Tooltip>
            <Button
              size="icon-sm"
              variant="ghost"
              aria-label={gt("Close editor")}
              onClick={() => void close()}
            >
              <XIcon />
            </Button>
          </header>
        ) : null}
        <div className="relative flex min-h-0 flex-1">
          <div className="relative min-h-0 min-w-0 flex-1 overflow-hidden">
            {tabs.map(({ app, url }) => (
              <div key={app.id} className={cn("absolute inset-0", active !== app.id && "hidden")}>
                <iframe
                  title={app.name}
                  className="size-full border-0"
                  // oxlint-disable-next-line react/iframe-missing-sandbox -- Separate-origin editors need scripts and their own document storage.
                  sandbox="allow-scripts allow-same-origin allow-downloads"
                  referrerPolicy="no-referrer"
                  src={url}
                />
                <Suspense fallback={null}>
                  <DesignMods appId={app.id} enabled={library.installed[app.id]?.mods ?? []} />
                </Suspense>
              </div>
            ))}
          </div>
          {drawer && show && tab ? (
            <aside className="absolute inset-y-0 right-0 z-40 w-72 max-w-full space-y-5 overflow-y-auto border-l bg-background p-4 shadow-md lg:static lg:shadow-none">
              <div className="flex items-center justify-between">
                <h2 className="font-semibold">{gt("{name} mods", { name: tab.app.name })}</h2>
                <Button
                  variant="ghost"
                  size="icon-xs"
                  aria-label={gt("Close mods")}
                  onClick={() => setDrawer(false)}
                >
                  <XIcon />
                </Button>
              </div>
              {designMods.map((mod) => (
                <label key={mod.id} className="flex items-center gap-2 text-sm">
                  <span className="flex-1 font-medium">
                    {m(mod.name)}
                    <span className="mt-1 block text-xs font-normal text-muted-foreground">
                      {m(mod.summary)}
                    </span>
                  </span>
                  <Switch
                    aria-label={m(mod.name)}
                    checked={library.installed[tab.app.id]?.mods.includes(mod.id) ?? false}
                    onCheckedChange={(v) => toggleMod(tab.app.id, mod.id, v)}
                  />
                </label>
              ))}
              <Suspense fallback={null}>
                <RecipeTools
                  appId={tab.app.id}
                  onEnable={(id: string) => toggleMod(tab.app.id, id, true)}
                />
              </Suspense>
            </aside>
          ) : null}
        </div>
      </section>
    </div>
  );
}
