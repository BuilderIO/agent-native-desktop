import { DISPATCH_STARTER_SETUP_APPS, isDispatchStarterSetupId } from "@agent-native/shell";

import type { StarterModOption } from "../onboarding/starterCatalog";

// Workspace apps the Store does not list. My Apps and installed access are unaffected.
const hiddenCatalogIds: ReadonlySet<string> = new Set(["slack-2", "tasks-2"]);

export const hiddenFromStore = (catalogId: string | undefined) =>
  catalogId !== undefined && hiddenCatalogIds.has(catalogId);

// Merge and Docs leave the Store's app lists in LauncherHome but stay reachable by link and once
// installed, so they are not in the set above. Their own mods leave the Store with them. A mod
// shared across apps, like Assistant Mentions, stays while any of its apps is not hidden from
// the lists above.
const hiddenAppModIds: ReadonlySet<string> = new Set([...hiddenCatalogIds, "merge-2", "content-2"]);

// A mod is hidden when every app it applies to is hidden, so it can't install what the Store won't list.
export function modHiddenFromStore(mod: StarterModOption) {
  const targets = isDispatchStarterSetupId(mod.id)
    ? DISPATCH_STARTER_SETUP_APPS[mod.id]
    : [mod.appCatalogId];
  return targets.length === 1 ? hiddenAppModIds.has(targets[0]!) : targets.every(hiddenFromStore);
}
