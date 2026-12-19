import { nativeDetailListings } from "./nativeDetailListings";
import { rankStore } from "@t3tools/shared/storeSearch";
import type { ShellAppEntry } from "@agent-native/shell";
import { workspaceAppName } from "@agent-native/shell/appNames";
import { artcraftCatalog, type ArtcraftApp } from "@agent-native/shell/artcraftCatalog";
import { useGT, useMessages } from "gt-react";
import { hasLocalWebListings, localWebModListings } from "./developerToolsCatalog";
import {
  canGet,
  canImportEditor,
  canLaunch,
  supportsStoreMods,
  editors,
  isLocalApp,
  isWorkspaceApp,
} from "./library";
import {
  nativeExternalCatalog,
  nativeExternalDiscoveryMods,
  nativeExternalListing,
  type NativeExternalAppId,
} from "./nativeExternalClient";
import { repo } from "./ProjectLinks";
import { editorTagline, featuredPitch } from "./storeFeatured";

export function useWorkspaceSubtitle() {
  const resolve = useMessages();
  const gt = useGT();
  return (app: ShellAppEntry, searchResult = false) => {
    const id = isWorkspaceApp(app) && app.catalogId;
    // Keep the service people searched for visible in a single line on narrow screens.
    if (searchResult) {
      if (id === "mail-2") return gt("Email synced with Gmail.");
      if (id === "calendar-2") return gt("Sync with Google Calendar.");
      if (id === "slack-2") return gt("Team chat connected to Slack.");
      if (id === "content-2") return gt("Docs synced with Notion.");
      if (id === "merge-2") return gt("Review GitHub pull requests.");
    }
    const pitch = id && featuredPitch(id);
    return pitch ? resolve(pitch) : app.description?.trim() || app.workspaceName;
  };
}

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
      id && !canImportEditor(app) && hasLocalWebListings(id)
        ? localWebModListings.filter((mod) => mod.appId === id)
        : (id && nativeExternalDiscoveryMods(id)) || []
    ).map((mod) => resolveMessage(mod.name));
    if (id && supportsStoreMods(id) && canGet(app) && canLaunch(app)) {
      for (const mod of nativeDetailListings) {
        if (mod.appId === id) mods.push(resolveMessage(mod.name));
      }
    }
    return {
      id,
      name,
      mods,
      text: [
        app.summary,
        app.alternative ? editorTagline(app, resolveMessage) : "",
        app.category,
        repo(app),
        artcraftCatalog.includes(app) ? "ArtCraft" : "",
        ...mods,
      ].join(" "),
    };
  };
}
export const STORE_NATIVE_MOD_APPS: readonly NativeExternalAppId[] = nativeExternalCatalog.flatMap(
  ({ id }) => {
    const listing = nativeExternalListing(id);
    return listing?.storeEnabled && nativeExternalDiscoveryMods(id).length ? [listing.id] : [];
  },
);

export function rankListingMods(query: string, m: ReturnType<typeof useMessages>, active = "all") {
  const candidates = STORE_NATIVE_MOD_APPS.flatMap((appId) => {
    if (active !== "all" && active !== appId) return [];
    const listing = nativeExternalListing(appId);
    const app = editors.find((entry) => entry.id === appId);
    if (!listing || !app || !canGet(app) || !canLaunch(app)) return [];
    return nativeExternalDiscoveryMods(appId).map((mod) => ({
      app,
      modId: mod.id,
      name: m(mod.name),
      summary: m(mod.summary),
    }));
  });
  for (const mod of [...localWebModListings, ...nativeDetailListings]) {
    if (active !== "all" && active !== mod.appId) continue;
    const app = editors.find((entry) => entry.id === mod.appId);
    if (!app || !supportsStoreMods(app.id) || !canGet(app) || !canLaunch(app)) continue;
    candidates.push({ app, modId: mod.id, name: m(mod.name), summary: m(mod.summary) });
  }
  return rankStore(candidates, query, ({ app, name, summary }) => ({
    modFor: app.id,
    name,
    text: [app.name, app.id, summary].join(" "),
  }));
}
