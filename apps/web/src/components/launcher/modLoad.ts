import { editionTabs, waitForModLoaded } from "./library";
import { localModRefreshMs } from "./localModRefresh";

// A local drawing keeps its change pending until the replacement board answers.
// Other pending tabs need a manual reload. Never force a dirty editor to close.
export async function modLoadOutcome(appId: string, id: string, queueDrained = true) {
  const tabs = editionTabs(appId);
  const pending = tabs.find((tab) => tab.pendingMods?.has(id));
  if (pending) {
    if (
      appId === "excalidraw" &&
      queueDrained &&
      pending.url?.endsWith("//excalidraw.artcraft.invalid/")
    ) {
      if (await waitForModLoaded(id, localModRefreshMs)) return "installed";
      if (!editionTabs(appId).length) return "installed";
    }
    return "reload";
  }
  if (tabs.some((tab) => tab.loadingMods?.has(id)) && !(await waitForModLoaded(id, 15_000)))
    return "reload";
  return "installed";
}
