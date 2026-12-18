import { useGT } from "gt-react";
import { RotateCwIcon } from "lucide-react";
import { useId } from "react";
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
 * One control for every separate-window app: Reload asks the app to quit the way Cmd+Q does, so
 * its own "save changes?" sheet protects unsaved work, then opens it again. Auto-reload is off
 * until the user turns it on.
 */
export function NativeReloadBar({
  appId,
  appName,
}: {
  readonly appId: string;
  readonly appName?: string;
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
      className="flex flex-wrap items-center justify-center gap-x-4 gap-y-2 rounded-xl bg-muted/50 px-3 py-2 text-sm"
    >
      <span role="status" className="flex items-center gap-2">
        <span
          aria-hidden
          className={`size-1.5 rounded-full ${pending ? "bg-primary" : "bg-muted-foreground/40"}`}
        />
        <span className={pending ? "font-medium text-foreground" : "text-muted-foreground"}>
          {blocked
            ? gt("Still open with the old version. Save your work, then reload.")
            : pending
              ? gt("Changes ready")
              : gt("Up to date")}
        </span>
      </span>
      <Button
        size="sm"
        variant={pending ? "default" : "outline"}
        disabled={busy}
        onClick={() => void reload()}
      >
        <RotateCwIcon aria-hidden className={busy ? "motion-safe:animate-spin" : undefined} />
        {busy ? gt("Reloading…") : gt("Reload {name}", { name })}
      </Button>
      <span className="flex items-center gap-2 text-muted-foreground">
        <Switch
          size="sm"
          aria-labelledby={labelId}
          checked={status.autoReload}
          onCheckedChange={(checked) => void setAutoReload(checked)}
        />
        <span id={labelId}>{gt("Auto-reload")}</span>
      </span>
    </div>
  );
}
