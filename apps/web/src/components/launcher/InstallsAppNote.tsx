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

// Get stays one click. While the app downloads first, this line follows its progress.
export function InstallsAppNote({ appId, name }: { appId: string; name: string }) {
  const { busy } = useLibrary();
  const running = !!useGetStage(appId) || busy === appId;
  if (!running) return null;
  return (
    <span
      data-installs-app={appId}
      className="mt-1 flex min-w-0 items-center gap-1 text-xs leading-4 text-muted-foreground"
    >
      <Spinner size="xs" aria-hidden />
      <span className="truncate">
        <GetProgressText app={appId} name={name} />
      </span>
    </span>
  );
}
