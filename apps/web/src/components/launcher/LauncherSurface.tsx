import { lazy, Suspense, useState, useEffect, type ReactNode } from "react";
import { useLocation } from "@tanstack/react-router";
import { Button } from "../ui/button";
import { useCopyToClipboard } from "~/hooks/useCopyToClipboard";
import { useGT } from "gt-react";
import { useStableCallback } from "~/hooks/useStableCallback";
import { useRenderedAppearance } from "~/hooks/useTheme";
import { isLauncherIndex, LauncherSideChatContext, useLauncherPreview } from "~/lib/appLauncher";
import { cn } from "~/lib/utils";
import {
  closeEditor,
  supportsCanvasRecipes,
  canMatchTheme,
  isAppTab,
  isLocalApp,
  isNativeApp,
  useLibrary,
} from "./library";
import { BlenderSurface } from "./BlenderSurface";
import { EditorModStore } from "./EditorModStore";
import { isSourceEditableEditor } from "@agent-native/shell/editorSources";
import { EditorSourceMod } from "./EditorSourceMod";
import { EditorStyles } from "./EditorStyles";
import { useLocalTab } from "./useLocalTab";
import { hasSource, subscribeToTabStop } from "./sourceClient";
import { LocalAppEditor } from "./LocalAppEditor";
import { EditorFrame } from "./FigcraftTabs";
import { T3Editor } from "./T3Editor";
const DesignMods = lazy(async () => ({
  default: (await import("./overlays/DesignMods")).DesignMods,
}));

function ReviewResult({ text }: { text: string }) {
  const gt = useGT();
  const { copyToClipboard, isCopied } = useCopyToClipboard<void>({});
  return (
    <div className="mx-auto flex h-full max-w-3xl flex-col gap-4 p-5">
      <div className="flex items-center justify-between gap-3">
        <h2 className="text-sm font-medium">{gt("Local feedback")}</h2>
        <Button size="sm" onClick={() => copyToClipboard(text)}>
          {isCopied ? gt("Copied") : gt("Copy")}
        </Button>
      </div>
      <pre className="min-h-0 flex-1 select-text overflow-y-auto font-sans text-sm whitespace-pre-wrap wrap-anywhere">
        {text}
      </pre>
    </div>
  );
}

function AppTab({
  id,
  visible,
}: {
  id: "hyperframes" | "worldmonitor" | "plannotator";
  visible: boolean;
}) {
  const [feedback, setFeedback] = useState<string>();
  const gt = useGT();
  const stopped = useStableCallback(() =>
    closeEditor(
      id,
      id === "hyperframes"
        ? gt("HyperFrames stopped. Reopen it to continue editing.")
        : gt("Could not open this app. Try again."),
    ),
  );
  const slot = useLocalTab(visible && feedback === undefined, stopped, null, id);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- A failed native process must also close a hidden tab.
  useEffect(
    () =>
      subscribeToTabStop((closed, result) => {
        if (closed !== id) return;
        if (id !== "plannotator" || result === undefined) stopped();
        else if (result) setFeedback(result);
        else closeEditor(id);
      }),
    [id, stopped],
  );
  if (feedback) return <ReviewResult text={feedback} />;
  return <div ref={slot} className="size-full" />;
}

export function LauncherSurface({ children }: { readonly children: ReactNode }) {
  const { tabs, active, sideChat, library, panel } = useLibrary();
  const drawer = panel === "mods";
  const enabled = useLauncherPreview();
  const appearance = useRenderedAppearance();
  const home = useLocation({ select: isLauncherIndex });
  const gt = useGT();
  const [editions, setEditions] = useState<Record<string, number>>({});
  const reloadEdition = (id: string) =>
    setEditions((prev) => ({ ...prev, [id]: (prev[id] ?? 0) + 1 }));
  const tab = tabs.find((t) => t.app.id === active);
  // Keep open editor frames mounted when switching layouts in Labs.
  if (tabs.length === 0) return children;
  const show = enabled && !!tab && (home || sideChat);
  return (
    <div className="relative flex size-full min-h-0 min-w-0 overflow-hidden [--launcher-pane:clamp(300px,25vw,360px)]">
      <div
        className={cn(
          "min-h-0 min-w-0 flex-1",
          show && panel !== "chat" && "hidden",
          // Keep fixed thread controls inside the chat pane.
          show &&
            sideChat &&
            "w-(--launcher-pane) max-w-full flex-none border-r bg-background [contain:layout]",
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
            {tabs.map(({ app, url, version, photo }) => (
              <div
                key={app.id}
                data-style-tab={app.id}
                style={{ colorScheme: appearance }}
                className={cn(
                  "absolute inset-0 has-[[data-figcraft-tabs=unified]]:[--figcraft-top:0px]",
                  active !== app.id && "hidden",
                )}
              >
                {isLocalApp(app) ? (
                  <LocalAppEditor
                    app={app}
                    url={url}
                    chatVisible={active === app.id && panel === "chat"}
                  />
                ) : isNativeApp(app) ? (
                  <BlenderSurface />
                ) : isAppTab(app.id) ? (
                  <AppTab id={app.id} visible={show && active === app.id} />
                ) : app.id === "t3" ? (
                  <T3Editor
                    visible={show && active === app.id}
                    drawer={drawer}
                    appearance={
                      enabled && !library.installed.t3?.mods.includes("independent-theme")
                        ? appearance
                        : null
                    }
                  />
                ) : (
                  <>
                    <EditorFrame
                      key={editions[app.id] ?? 0}
                      visible={show && active === app.id}
                      editorId={app.id}
                      photo={photo}
                      name={app.name}
                      url={url}
                      unified={
                        app.id === "figcraft" &&
                        !library.installed.figcraft?.mods.includes("original-tabs")
                      }
                      appearance={
                        canMatchTheme({ app, url, version })
                          ? enabled &&
                            !library.installed[app.id]?.mods.includes("independent-theme")
                            ? appearance
                            : null
                          : undefined
                      }
                    />
                    {supportsCanvasRecipes(app.id) && (
                      <Suspense fallback={null}>
                        <DesignMods
                          appId={app.id}
                          enabled={library.installed[app.id]?.mods ?? []}
                        />
                      </Suspense>
                    )}
                  </>
                )}
                {!photo && app.web && hasSource ? (
                  isSourceEditableEditor(app.id) ? (
                    <EditorSourceMod
                      appId={app.id}
                      name={app.name}
                      version={version}
                      visible={show && active === app.id && drawer}
                      onEditionChange={() => reloadEdition(app.id)}
                    />
                  ) : (
                    <EditorStyles
                      appId={app.id}
                      version={version}
                      visible={show && active === app.id && drawer}
                    />
                  )
                ) : null}
              </div>
            ))}
          </div>
          {drawer &&
          show &&
          tab &&
          !isLocalApp(tab.app) &&
          !isNativeApp(tab.app) &&
          !isAppTab(tab.app.id) &&
          tab.app.id !== "t3" ? (
            <EditorModStore key={tab.app.id} tab={tab} />
          ) : null}
        </div>
      </section>
    </div>
  );
}
