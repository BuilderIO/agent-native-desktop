import { useGT } from "gt-react";
import { RotateCwIcon } from "lucide-react";
import { useId } from "react";
import { cn } from "~/lib/utils";
import { Button } from "../ui/button";
import { Switch } from "../ui/switch";
import { nativeExternalListing } from "./nativeExternalClient";
import { useNativeReload } from "./nativeReloadClient";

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
  "compositor",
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
      aria-label={gt("Reload {name}", { name })}
      className={cn(
        "flex flex-wrap items-center justify-center gap-x-4 gap-y-2 text-sm",
        className,
      )}
    >
      <Button variant="ghost-muted" size="sm" disabled={busy} onClick={() => void reload()}>
        <RotateCwIcon aria-hidden className={busy ? "motion-safe:animate-spin" : undefined} />
        {busy ? gt("Reloading…") : gt("Reload {name}", { name })}
        {pending && !busy ? (
          <span
            aria-hidden

            className="size-1.5 rounded-full bg-primary"
          />
        ) : null}
      </Button>
      {pending ? (
        <span role="status" className="sr-only">
          {gt("Changes ready")}
        </span>
      ) : null}
      <span className="flex items-center gap-2 text-muted-foreground">
        <Switch
          size="sm"
          aria-labelledby={labelId}
          checked={status.autoReload}
          onCheckedChange={(checked) => void setAutoReload(checked)}
        />
        <span id={labelId}>{gt("Auto-reload")}</span>
      </span>
      {blocked ? (
        <p role="alert" className="basis-full text-xs text-muted-foreground">
          {gt("Still open with the old version. Save your work, then reload.")}
        </p>
      ) : null}
    </div>
  );
}
