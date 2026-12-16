import { useBundledWorkspaceAppsOnly } from "@agent-native/shell";
import { useEffect, useState } from "react";

import { featuredStoreApps } from "./storeFeatured";
import { readLocalApps, useLibrary } from "./library";
import { hasSource } from "./sourceClient";

/**
 * Whether the New chat page should offer the Store: nothing installed, no custom local app, and only
 * the apps that ship with Desktop to show. It stays false until every one of those is known, so the
 * page never shows the Store and then gives way to the user's apps.
 */
export function useStorePreview(enabled: boolean) {
  const bundledOnly = useBundledWorkspaceAppsOnly();
  const installed = Object.keys(useLibrary().library.installed).length;
  const [localApps, setLocalApps] = useState<number | null>(hasSource ? null : 0);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the desktop's local app list is external and read once per visit and cleared when it ends
  useEffect(() => {
    if (!enabled || !hasSource) return;
    let live = true;
    void readLocalApps().then(
      (apps) => live && setLocalApps(apps.length),
      () => live && setLocalApps(null),
    );
    return () => {
      live = false;
      // A result belongs to its visit. The next one starts unknown, so a stale empty list never shows the Store.
      setLocalApps(null);
    };
  }, [enabled]);
  return (
    enabled && bundledOnly && installed === 0 && localApps === 0 && featuredStoreApps().length > 0
  );
}
