import { useGT } from "gt-react";
import { DownloadIcon } from "lucide-react";
import { Spinner } from "../ui/spinner";
import { GetProgressText, useGetStage } from "./getProgress";
import { canLaunch, editors, useLibrary } from "./library";

/** The app a mod Get downloads first, when it is not on this device yet. */
export function appInstalledByMod(appId: string | undefined, installed: Record<string, unknown>) {
  const app = editors.find((editor) => editor.id === appId);
  // acquireForMod opens these two without a download.
  if (!app || app.id === "worldmonitor" || app.id === "drawdb") return;
  return canLaunch(app) && !installed[app.id] ? app : undefined;
}

// Get stays one click. This line says which app comes with the mod, then follows its download.
export function InstallsAppNote({ appId, name }: { appId: string; name: string }) {
  const gt = useGT();
  const { busy, getting } = useLibrary();
  const running = !!useGetStage(appId) || busy === appId || getting.includes(appId);
  return (
    <span
      data-installs-app={appId}
      className="mt-1 flex min-w-0 items-center gap-1 text-xs leading-4 text-muted-foreground"
    >
      {running ? (
        <Spinner size="xs" aria-hidden />
      ) : (
        <DownloadIcon aria-hidden className="size-3 shrink-0" />
      )}
      <span className="truncate">
        {running ? (
          <GetProgressText app={appId} name={name} />
        ) : (
          gt("Installs {app}", { app: name })
        )}
      </span>
    </span>
  );
}
