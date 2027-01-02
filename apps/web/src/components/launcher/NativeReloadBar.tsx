import type { ArtcraftApp } from "@agent-native/shell/artcraftCatalog";
import { acquireById, useLibrary } from "./library";
import { editorTagline } from "./storeFeatured";
import { useGT, useMessages } from "gt-react";
import { RotateCwIcon, XIcon } from "lucide-react";
import { useId } from "react";
import { cn } from "~/lib/utils";
import { Button } from "../ui/button";
import { Spinner } from "../ui/spinner";
import { MeetingControls } from "./MeetingControls";
import { GetProgressText } from "./getProgress";
import { Switch } from "../ui/switch";
import { AppTile } from "./StoreArt";
import { nativeExternalListing, type NativeExternalAppStatus } from "./nativeExternalClient";
import { managedNativeApp, manualNativeReload, useNativeReload } from "./nativeReloadClient";

export function NativePaneAction({
  app,
  state,
  preparing: settingUp,
  retry,
  resume,
  failureMessage,
  open,
  restoring,
}: {
  open?: (() => void) | undefined;
  retry?: (() => void) | undefined;
  resume?: (() => void) | undefined;
  failureMessage?: string | undefined;
  preparing: boolean;
  restoring: boolean;
  app: ArtcraftApp;
  state: NativeExternalAppStatus | null | undefined;
}) {
  const gt = useGT();
  const m = useMessages();
  const { busy: opening, error, cancelEditorGet, cancelMeetilyRepair } = useLibrary();
  // A Get can still own its agent turn after the installed app has opened.
  const repair = app.id === "meetily" ? cancelMeetilyRepair : null;
  const preparing = settingUp || !!repair;
  const cancel = repair ?? (settingUp ? cancelEditorGet.get(app.id) : undefined);
  const { status, busy, blocked, reload, setAutoReload } = useNativeReload(
    app.id,
    !preparing && canReloadNativeApp(app.id),
    managedNativeApp(state) ? "preference" : "manual",
  );
  const managed = !preparing && managedNativeApp(state);
  const running = status?.running ?? state?.running;
  const pending = status?.running && status.changesPending;
  const terminal = app.id === "ghostty";
  const reopen = pending && !manualNativeReload(app.id, status) && managed;
  return (
    <div className="space-y-2">
      <div className="flex items-start gap-4">
        <div
          data-store-morph="icon"
          className="shrink-0 @sm/native:[&>*]:size-20 @3xl/native:[&>*]:size-24"
        >
          <AppTile app={app} />
        </div>
        <div className="min-w-0">
          <h1
            data-store-morph="title"
            className="w-fit text-2xl font-bold tracking-tight wrap-anywhere"
          >
            {app.name}
            {managed && (state?.hasProfileChanges || state?.mods.some((mod) => mod.enabled)) && (
              <span className="text-muted-foreground"> · {gt`Custom`}</span>
            )}
          </h1>
          <p data-store-morph="tagline" className="mt-1 w-fit text-sm text-muted-foreground">
            {editorTagline(app, m)}
          </p>
          <div className="mt-3 flex min-h-7 flex-wrap items-center gap-2">
            {retry || resume ? (
              <>
                {retry ? <Button size="sm-pill" onClick={retry}>{gt`Try again`}</Button> : null}
                {resume ? (
                  <Button size="sm-pill" variant={retry ? "outline" : "default"} onClick={resume}>
                    {gt`Connect AI`}
                  </Button>
                ) : null}
              </>
            ) : preparing ? (
              <>
                <span
                  data-store-morph="action"
                  role="status"
                  className="flex h-7 min-w-0 items-center gap-2 rounded-full bg-foreground px-3.5 text-ui font-medium text-background"
                >
                  <Spinner size="sm" tone="current" />
                  <span className="truncate">
                    <GetProgressText app={app.id} name={app.name} />
                  </span>
                </span>
                {cancel && (
                  <Button
                    size="icon-xs"
                    variant="ghost-muted"
                    aria-label={gt`Cancel`}
                    onClick={cancel}
                  >
                    <XIcon />
                  </Button>
                )}
              </>
            ) : (
              <Button
                size="sm-pill"
                variant={running && !reopen ? "outline" : "default"}
                disabled={busy || !!opening || restoring}
                onClick={
                  open ??
                  (() =>
                    reopen ? void reload() : void acquireById(app.id, "open", undefined, true))
                }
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
            {status?.running && !preparing && managed && !manualNativeReload(app.id, status) && (
              <AutoReload checked={status.autoReload} onChange={setAutoReload} />
            )}
          </div>
        </div>
      </div>
      {app.id === "handy" && managed && state?.running && state.handyNeedsAccessibility && (
        <p role="status" className="text-xs text-muted-foreground">
          {gt`If you already allowed Accessibility and Continue is still disabled, quit Handy (⌘Q) and reopen it here.`}
        </p>
      )}
      {app.id === "handy" && managed && state?.earlierLibrary && (
        <p
          role="status"
          className="text-xs text-muted-foreground"
        >{gt`Older Handy files stay in Agent-Native’s Handy profile. Open uses your Mac’s Handy library.`}</p>
      )}
      {app.id === "openwhispr" && managed && state?.earlierLibrary && (
        <p
          role="status"
          className="text-xs text-muted-foreground"
        >{gt`Older OpenWhispr files stay in Agent-Native’s OpenWhispr profile. Open uses your Mac’s OpenWhispr library.`}</p>
      )}
      {app.id === "meetily" && managed && <MeetingControls recordingOnly />}
      {preparing ? (
        failureMessage ? (
          <p role="alert" className="text-xs text-muted-foreground">
            {failureMessage}
          </p>
        ) : null
      ) : blocked || error ? (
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
  "rscode",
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
          <span aria-hidden className="size-1.5 rounded-full bg-primary" />
        ) : null}
      </Button>
      {pending ? (
        <span role="status" className="sr-only">
          {gt`Changes ready`}
        </span>
      ) : null}
      <AutoReload checked={status.autoReload} onChange={setAutoReload} />
      {blocked ? (
        <p role="alert" className="basis-full text-xs text-muted-foreground">
          {gt`Still open with the old version. Save your work, then reload.`}
        </p>
      ) : null}
    </div>
  );
}

function AutoReload({
  checked,
  onChange,
}: {
  checked: boolean;
  onChange: (enabled: boolean) => void;
}) {
  const gt = useGT();
  const labelId = useId();
  return (
    <span className="flex items-center gap-2 text-muted-foreground">
      <Switch size="sm" aria-labelledby={labelId} checked={checked} onCheckedChange={onChange} />
      <span id={labelId}>{gt`Auto-reload`}</span>
    </span>
  );
}
