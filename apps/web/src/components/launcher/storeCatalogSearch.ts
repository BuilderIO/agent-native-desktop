import { rankStore } from "@t3tools/shared/storeSearch";
import type { ShellAppEntry } from "@agent-native/shell";
import { workspaceAppName } from "@agent-native/shell/appNames";
import { artcraftCatalog, type ArtcraftApp } from "@agent-native/shell/artcraftCatalog";
import { useMessages } from "gt-react";
import { hasLocalWebListings, localWebModListings } from "./developerToolsCatalog";
import { canGet, canLaunch, editors, isLocalApp, isWorkspaceApp } from "./library";
import { nativeExternalListing, type NativeExternalAppId } from "./nativeExternalClient";
import { repo } from "./ProjectLinks";
import { useWorkspaceSubtitle } from "./WorkspaceAppDetail";

export type LauncherApp = ArtcraftApp | ShellAppEntry;
export const appKey = (app: LauncherApp) => ("appId" in app ? app.profileId : app.id);
export const appLabel = (app: LauncherApp) => ("appId" in app ? workspaceAppName(app) : app.name);

export function useDescribeApp() {
  const resolveMessage = useMessages();
  const subtitle = useWorkspaceSubtitle();
  return function describeApp(app: LauncherApp) {
    const name = appLabel(app);
    if ("appId" in app)
      return {
        name,
        id: isWorkspaceApp(app) ? app.catalogId : undefined,
        text: [
          app.displayName,
          app.catalogId === "design" ? "design" : "",
          app.workspaceName,
          app.description,
          subtitle(app),
        ].join(" "),
      };
    const id = isLocalApp(app) ? undefined : app.id;
    const mods = (
      id && hasLocalWebListings(id)
        ? localWebModListings.filter((mod) => mod.appId === id)
        : (id && nativeExternalListing(id)?.mods) || []
    ).map((mod) => resolveMessage(mod.name));
    return {
      id,
      name,
      mods,
      text: [
        app.summary,
        app.category,
        repo(app),
        artcraftCatalog.includes(app) ? "ArtCraft" : "",
        ...mods,
      ].join(" "),
    };
  };
}
export const STORE_BROWSER_MOD_APPS: readonly NativeExternalAppId[] = [
  "zen",
  "brave",
  "zed",
  "lapce",
  "codeedit",
  "compositor",
  "rustyfiles",
];

export function rankListingMods(query: string, m: ReturnType<typeof useMessages>, active = "all") {
  const candidates = STORE_BROWSER_MOD_APPS.flatMap((appId) => {
    if (active !== "all" && active !== appId) return [];
    const listing = nativeExternalListing(appId);
    const app = editors.find((entry) => entry.id === appId);
    if (!listing || !app || !canGet(app) || !canLaunch(app)) return [];
    return listing.mods.map((mod) => ({
      app,
      modId: mod.id,
      name: m(mod.name),
      summary: m(mod.summary),
    }));
  });
  for (const mod of localWebModListings) {
    if (active !== "all" && active !== mod.appId) continue;
    const app = editors.find((entry) => entry.id === mod.appId);
    if (!app || !canGet(app) || !canLaunch(app)) continue;
    candidates.push({ app, modId: mod.id, name: m(mod.name), summary: m(mod.summary) });
  }
  return rankStore(candidates, query, ({ app, name, summary }) => ({
    modFor: app.id,
    name,
    text: [app.name, app.id, summary].join(" "),
  }));
}
