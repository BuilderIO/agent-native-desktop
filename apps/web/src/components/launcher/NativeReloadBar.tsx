import type { ArtcraftApp } from "@agent-native/shell/artcraftCatalog";
import { acquireById, useLibrary } from "./library";
import { useGT } from "gt-react";
import { RotateCwIcon } from "lucide-react";
import { useId } from "react";
import { cn } from "~/lib/utils";
import { Button } from "../ui/button";
import { Spinner } from "../ui/spinner";
import { GetProgressText } from "./getProgress";
import { Switch } from "../ui/switch";
import { AppTile } from "./StoreArt";
import { nativeExternalListing, type NativeExternalAppStatus } from "./nativeExternalClient";
import { managedNativeApp, manualNativeReload, useNativeReload } from "./nativeReloadClient";

export function NativePaneAction({
  app,
  state,
  preparing,
  restoring,
}: {
  preparing: boolean;
  restoring: boolean;
  app: ArtcraftApp;
  state: NativeExternalAppStatus | null | undefined;
}) {
  const gt = useGT();
  const { busy: opening, error } = useLibrary();
  const { status, busy, blocked, reload } = useNativeReload(app.id, !preparing, "manual");
  const managed = !preparing && managedNativeApp(state);
  const running = status?.running ?? state?.running;
  const pending = status?.running && status.changesPending;
  const terminal = app.id === "ghostty";
  const reopen = pending && !manualNativeReload(app.id, status) && managed;
  return (
    <div className="space-y-2 border-b px-4 py-3">
      <div className="flex min-h-8 items-center gap-2">
        <AppTile app={app} small />
        <h2 className="min-w-0 flex-1 truncate font-medium">
          {app.name}
          {managed &&
            (state?.canRollbackEdit ||
              state?.profileEditId ||
              state?.mods.some((mod) => mod.enabled)) && (
              <span className="text-muted-foreground"> · {gt`Custom`}</span>
            )}
        </h2>
        {preparing ? (
          <span
            role="status"
            className="flex max-w-3/5 items-center gap-1.5 text-xs text-muted-foreground"
          >
            <Spinner size="sm" tone="muted" />
            <span className="truncate">
              <GetProgressText app={app.id} name={app.name} />
            </span>
          </span>
        ) : (
          <Button
            size="sm"
            variant={running && !reopen ? "outline" : "default"}
            disabled={busy || !!opening || restoring}
            onClick={() => (reopen ? void reload() : void acquireById(app.id, "open"))}
          >
            {busy
              ? gt`Reloading…`
              : reopen
                ? gt`Reopen`
                : running
                  ? gt`Show ${{ name: app.name }}`
                  : gt`Open ${{ name: app.name }}`}
          </Button>
        )}
      </div>
      {preparing ? null : blocked || error ? (
        <p role="alert" className="text-xs text-muted-foreground">
          {blocked ? gt`Still open with the old version. Save your work, then reload.` : error}
        </p>
      ) : pending ? (
        <p role="status" className="text-xs text-muted-foreground">
          {terminal
            ? gt`Press ⌘⇧, in your Ghostty window to reload the saved settings.`
            : gt`Changes saved. Reopen ${{ appName: app.name }} to apply them.`}
        </p>
      ) : null}
    </div>
  );
}

/** Apps whose separate window loads its mods and settings once, at start. */
export function canReloadNativeApp(appId: string) {
  return appId !== "t3" && nativeReloadIds.has(appId);
}
const nativeNames: Readonly<Record<string, string>> = {
  dbeaver: "DBeaver",
  appflowy: "AppFlowy",
  blender: "Blender",
};
function nativeAppName(appId: string) {
  return nativeNames[appId] ?? nativeExternalListing(appId)?.name ?? appId;
}
const nativeReloadIds = new Set([
  "zed",
  "ghostty",
  "musescore",
  "dbeaver",
  "appflowy",
  "blender",
  "lapce",
  "codeedit",
  "helio",
  "audacity",
  "mixxx",
  "drawio",
  "compositor",
  "bruno",
  "rustyfiles",
]);

/**
 * One quiet row for every separate-window app: Reload asks the app to quit the way Cmd+Q does, so
 * its own "save changes?" sheet protects unsaved work, then opens it again. A dot on the button
 * marks changes that are waiting. Auto-reload is off until the user turns it on.
 */
export function NativeReloadBar({
  appId,
  appName,
  className,
}: {
  readonly appId: string;
  readonly appName?: string;
  readonly className?: string;
}) {
  const gt = useGT();
  const name = appName ?? nativeAppName(appId);
  const labelId = useId();
  const { status, busy, blocked, reload, setAutoReload } = useNativeReload(appId);
  if (!status?.running) return null;
  const pending = status.changesPending;
  return (
    <div
      role="group"
      aria-label={gt`Reload ${{ name }}`}
      className={cn(
        "flex flex-wrap items-center justify-center gap-x-4 gap-y-2 text-sm",
        className,
      )}
    >
      <Button variant="ghost-muted" size="sm" disabled={busy} onClick={() => void reload()}>
        <RotateCwIcon aria-hidden className={busy ? "motion-safe:animate-spin" : undefined} />
        {busy ? gt`Reloading…` : gt`Reload ${{ name }}`}
        {pending && !busy ? (
          <span
            aria-hidden

            className="size-1.5 rounded-full bg-primary"
          />
        ) : null}
      </Button>
      {pending ? (
        <span role="status" className="sr-only">
          {gt`Changes ready`}
        </span>
      ) : null}
      <span className="flex items-center gap-2 text-muted-foreground">
        <Switch
          size="sm"
          aria-labelledby={labelId}
          checked={status.autoReload}
          onCheckedChange={(checked) => void setAutoReload(checked)}
        />
        <span id={labelId}>{gt`Auto-reload`}</span>
      </span>
      {blocked ? (
        <p role="alert" className="basis-full text-xs text-muted-foreground">
          {gt`Still open with the old version. Save your work, then reload.`}
        </p>
      ) : null}
    </div>
  );
}
