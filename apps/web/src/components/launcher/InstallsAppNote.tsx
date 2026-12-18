import { canLaunch, editors } from "./library";

/** The app a mod Get downloads first, when it is not on this device yet. */
export function appInstalledByMod(appId: string | undefined, installed: Record<string, unknown>) {
  const app = editors.find((editor) => editor.id === appId);
  // acquireForMod opens these two without a download.
  if (!app || app.id === "worldmonitor" || app.id === "drawdb") return;
  return canLaunch(app) && !installed[app.id] ? app : undefined;
}
