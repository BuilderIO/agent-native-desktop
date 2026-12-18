import { editionTabs, waitForModLoaded } from "./library";

// Saving a change does not replace a live document. Only wait for frames
// already reloading. A dirty tab keeps its work and its pending reload.
export async function modLoadOutcome(appId: string, id: string) {
  const tabs = editionTabs(appId);
  if (tabs.some((tab) => tab.pendingMods?.has(id))) return "reload";
  if (tabs.some((tab) => tab.loadingMods?.has(id)) && !(await waitForModLoaded(id, 15_000)))
    return "reload";
  return "installed";
}
