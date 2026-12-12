import { lazy, Suspense, type ReactNode } from "react";
import { useLocation } from "@tanstack/react-router";
import { useGT, useMessages } from "gt-react";
import { XIcon } from "lucide-react";
import { isLauncherIndex, LauncherSideChatContext, useLauncherPreview } from "~/lib/appLauncher";
import { cn } from "~/lib/utils";
import { Button } from "../ui/button";
import { Switch } from "../ui/switch";
import { designMods, isLocalApp, toggleDrawer, toggleMod, useLibrary } from "./library";
import { EditorStyles } from "./EditorStyles";
import { hasSource } from "./sourceClient";
import { LocalAppEditor } from "./LocalAppEditor";
import { FigcraftFrame } from "./FigcraftTabs";
import { T3Editor } from "./T3Editor";
const DesignMods = lazy(async () => ({
  default: (await import("./overlays/DesignMods")).DesignMods,
}));
const RecipeTools = lazy(async () => ({
  default: (await import("./overlays/DesignMods")).RecipeTools,
}));
export function LauncherSurface({ children }: { readonly children: ReactNode }) {
  const { tabs, active, sideChat, library, drawer } = useLibrary();
  const enabled = useLauncherPreview();
  const home = useLocation({ select: isLauncherIndex });
  const gt = useGT();
  const m = useMessages();
  const tab = tabs.find((t) => t.app.id === active);
  // Keep open editor frames mounted when switching layouts in Labs.
  if (tabs.length === 0) return children;
  const show = enabled && !!tab && (home || sideChat);
  return (
    <div className="flex size-full min-h-0 min-w-0 flex-col overflow-hidden md:flex-row">
      <div
        className={cn(
          "min-h-0 min-w-0 flex-1",
          show && !sideChat && "hidden",
          // Keep fixed thread controls inside the chat pane.
          show && sideChat && "[contain:layout] md:max-w-[clamp(288px,25%,368px)] md:border-r",
        )}
        data-app-split-chat={show && sideChat ? "true" : undefined}
      >
        <LauncherSideChatContext value={show && sideChat}>{children}</LauncherSideChatContext>
      </div>
      <section
        className={cn(
          "relative flex min-h-0 min-w-0 flex-1 flex-col bg-background",
          !show && "hidden",
        )}
        aria-label={gt("Editor")}
      >
        <div className="relative flex min-h-0 flex-1">
          <div className="relative min-h-0 min-w-0 flex-1 overflow-hidden">
            {tabs.map(({ app, url, version }) => (
              <div
                key={app.id}
                data-style-tab={app.id}
                className={cn(
                  "absolute inset-0 has-[[data-figcraft-tabs=unified]]:[--figcraft-top:0px]",
                  active !== app.id && "hidden",
                )}
              >
                {isLocalApp(app) ? (
                  <LocalAppEditor app={app} url={url} chatVisible={active === app.id && sideChat} />
                ) : app.id === "t3" ? (
                  <T3Editor visible={show && active === app.id} drawer={drawer} />
                ) : (
                  <>
                    {app.id === "figcraft" ? (
                      <FigcraftFrame
                        url={url}
                        unified={!library.installed.figcraft?.mods.includes("original-tabs")}
                      />
                    ) : (
                      <iframe
                        title={app.name}
                        className="size-full border-0"
                        // oxlint-disable-next-line react/iframe-missing-sandbox -- Separate-origin editors need scripts and their own document storage.
                        sandbox="allow-scripts allow-same-origin allow-downloads"
                        referrerPolicy="no-referrer"
                        src={url}
                      />
                    )}
                    <Suspense fallback={null}>
                      <DesignMods appId={app.id} enabled={library.installed[app.id]?.mods ?? []} />
                    </Suspense>
                  </>
                )}
                {app.web && hasSource ? (
                  <EditorStyles
                    appId={app.id}
                    version={version}
                    visible={show && active === app.id && drawer}
                  />
                ) : null}
              </div>
            ))}
          </div>
          {drawer && show && tab && !isLocalApp(tab.app) && tab.app.id !== "t3" ? (
            <aside className="absolute inset-y-0 right-0 z-40 w-72 max-w-full space-y-5 overflow-y-auto border-l bg-background p-4 shadow-md lg:static lg:shadow-none">
              <div className="flex items-center justify-between">
                <h2 className="font-semibold">{gt("{name} mods", { name: tab.app.name })}</h2>
                <Button
                  variant="ghost"
                  size="icon-xs"
                  aria-label={gt("Close mods")}
                  onClick={toggleDrawer}
                >
                  <XIcon />
                </Button>
              </div>
              {tab.app.id === "figcraft" &&
              tab.app.web &&
              tab.url.endsWith("//figcraft.artcraft.invalid/") ? (
                <label className="flex items-center justify-between gap-2 text-sm font-medium">
                  {gt("Use Agent Native tabs")}
                  <Switch
                    aria-label={gt("Use Agent Native tabs")}
                    checked={!library.installed.figcraft?.mods.includes("original-tabs")}
                    onCheckedChange={(v) => toggleMod("figcraft", "original-tabs", !v)}
                  />
                </label>
              ) : null}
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
              <div data-style-controls={tab.app.id} />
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
