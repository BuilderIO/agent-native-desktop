import type { ArtcraftApp } from "@agent-native/shell/artcraftCatalog";
import { useGT } from "gt-react";
import { useRef, useState } from "react";
import { Button } from "../ui/button";
import { NativeReloadBar, canReloadNativeApp } from "./NativeReloadBar";
import { AppTile } from "./StoreArt";
import { setAppPaneHidden, useLibrary } from "./library";
import { nativeLauncher, useNativeWindowMode } from "./nativeWindowClient";
import { useEditorChat } from "./useEditorChat";
import { shrinkWindowByPane } from "./windowWidth";

/**
 * What the app pane shows while its app runs in a separate window. The chat keeps working, and
 * Shrink to chat hands the pane's width back so the window becomes a compact sidebar and chat.
 */
export function SeparateWindowCard({
  app,
  onBringToFront,
  onOpenHere,
}: {
  readonly app: ArtcraftApp;
  readonly onBringToFront: () => Promise<unknown>;
  readonly onOpenHere?: () => Promise<unknown> | void;
}) {
  const gt = useGT();
  const root = useRef<HTMLDivElement>(null);
  const { sideChat } = useLibrary();
  const toggleChat = useEditorChat(app.id, undefined);
  const [failed, setFailed] = useState(false);
  const attempt = (action: () => Promise<unknown> | void) => {
    setFailed(false);
    void Promise.resolve()
      .then(action)
      .catch(() => setFailed(true));
  };
  const shrink = () =>
    attempt(async () => {
      const paneWidth = root.current?.getBoundingClientRect().width ?? 0;
      if (!sideChat) toggleChat();
      setAppPaneHidden(true);
      await shrinkWindowByPane(paneWidth);
    });
  return (
    <div
      ref={root}
      className="flex min-h-full flex-col items-center justify-center gap-4 p-6 text-center"
    >
      <AppTile app={app} />
      <div className="space-y-1">
        <h2 className="text-base font-semibold tracking-tight">
          {gt("{name} is open in a separate window", { name: app.name })}
        </h2>
        <p className="text-sm text-muted-foreground">{gt("You can still chat with it here.")}</p>
      </div>
      <div className="flex flex-wrap justify-center gap-2">
        <Button onClick={shrink}>{gt("Shrink to chat")}</Button>
        <Button variant="ghost" onClick={() => attempt(onBringToFront)}>
          {gt("Bring to front")}
        </Button>
        {onOpenHere ? (
          <Button variant="ghost" onClick={() => attempt(onOpenHere)}>
            {gt("Open here")}
          </Button>
        ) : null}
      </div>
      {canReloadNativeApp(app.id) ? (
        <NativeReloadBar
          appId={app.id}
          appName={app.name}
          className="mt-2 w-full max-w-xs border-t border-border/60 pt-4"
        />
      ) : null}
      {failed ? (
        <p role="alert" className="text-sm text-destructive">
          {gt("Could not change the window.")}
        </p>
      ) : null}
    </div>
  );
}

/** Covers a native app's tab while the desktop leaves its window separate; the tab stays mounted beneath. */
export function NativeSeparateWindow({ app }: { readonly app: ArtcraftApp }) {
  const [mode, setMode] = useNativeWindowMode();
  const launch = nativeLauncher(app.id);
  if (!launch || mode !== "off") return null;
  return (
    <div className="absolute inset-0 z-10 overflow-auto bg-background">
      <SeparateWindowCard
        app={app}
        onBringToFront={launch}
        onOpenHere={() => setMode("side-by-side")}
      />
    </div>
  );
}
