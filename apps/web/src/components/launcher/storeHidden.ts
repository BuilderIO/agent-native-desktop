import { DISPATCH_STARTER_SETUP_APPS, isDispatchStarterSetupId } from "@agent-native/shell";

import type { StarterModOption } from "../onboarding/starterCatalog";

// Workspace apps the Store does not list. My Apps and installed access are unaffected.
const hiddenCatalogIds: ReadonlySet<string> = new Set(["merge-2", "slack-2"]);

export const hiddenFromStore = (catalogId: string | undefined) =>
  catalogId !== undefined && hiddenCatalogIds.has(catalogId);

// A mod is hidden when every app it applies to is hidden, so it can't install what the Store won't list.
export function modHiddenFromStore(mod: StarterModOption) {
  const targets = isDispatchStarterSetupId(mod.id)
    ? DISPATCH_STARTER_SETUP_APPS[mod.id]
    : [mod.appCatalogId];
  return targets.every(hiddenFromStore);
}
