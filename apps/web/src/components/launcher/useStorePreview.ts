import { useBundledWorkspaceAppsOnly, useWorkspaceAppEntries } from "@agent-native/shell";
import { useEffect, useState } from "react";

import { featuredStoreApps } from "./storeFeatured";
import { editors, isLauncherApp, readLocalApps, useLibrary, type LocalApp } from "./library";
import { hasSource } from "./sourceClient";

export function useInstalledApps(enabled: boolean) {
  const { installed, installedProfiles } = useLibrary().library;
  const entries = useWorkspaceAppEntries();
  const [localApps, setLocalApps] = useState<LocalApp[] | null>(hasSource ? null : []);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the desktop's local app list is external and read once per visit and cleared when it ends
  useEffect(() => {
    if (!enabled || !hasSource) return;
    let live = true;
    void readLocalApps().then(
      (apps) => live && setLocalApps(apps),
      () => live && setLocalApps(null),
    );
    return () => {
      live = false;
      // A result belongs to its visit. The next one starts unknown, so a stale empty list never shows the Store.
      setLocalApps(null);
    };
  }, [enabled]);
  const installedApps = enabled
    ? [
        ...(localApps ?? []),
        ...editors.filter((app) => installed[app.id]),
        ...entries.filter((app) => isLauncherApp(app) && installedProfiles.includes(app.profileId)),
      ]
    : [];
  return { installedApps, loaded: localApps !== null };
}

/**
 * Whether the New chat page should offer the Store: nothing installed, no custom local app, and only
 * the apps that ship with Desktop to show. It stays false until every one of those is known, so the
 * page never shows the Store and then gives way to the user's apps.
 */
export function useStorePreview(enabled: boolean) {
  const bundledOnly = useBundledWorkspaceAppsOnly();
  const { installedApps, loaded } = useInstalledApps(enabled);
  return {
    installedApps,
    showStorePreview:
      enabled &&
      bundledOnly &&
      loaded &&
      installedApps.length === 0 &&
      featuredStoreApps().length > 0,
  };
}
