import {
  appEntryForTag,
  appTagMenuItems,
  collectAppTags,
  openWorkspaceApp,
  workspaceAppEntries,
  workspaceRpcAppId,
  type AppTagEntry,
  type ShellAppEntry,
} from "@agent-native/shell";
import { firstPartyStoreApps } from "@t3tools/shared/storeLink";
import type { ScopedThreadRef } from "@t3tools/contracts";
import { readLauncherPreview } from "../../lib/appLauncher";
import { artcraftIcons } from "../launcher/icons";
import { openAppArtwork } from "../launcher/openAppIcons";
import {
  editors,
  canGet,
  canImportEditor,
  canLaunch,
  isAppInstalled,
  isLauncherApp,
  isWorkspaceApp,
  isWorkspaceInstalled,
} from "../launcher/library";
import { acquireFromChat } from "../launcher/installChat";

const catalogs = new WeakMap<readonly ShellAppEntry[], readonly AppTagEntry[]>();

export function composerApps(workspaces: readonly ShellAppEntry[]): readonly AppTagEntry[] {
  if (!readLauncherPreview()) return workspaces;
  const cached = catalogs.get(workspaces);
  if (cached) return cached;
  const entries: AppTagEntry[] = workspaces.filter(isLauncherApp);
  const ids = new Set(entries.map(workspaceRpcAppId));
  for (const app of editors) {
    if (ids.has(app.id) || !canLaunch(app)) continue;
    entries.push({
      appId: app.id,
      displayName: app.name,
      workspaceId: "editor",
      workspaceName: "",
      artwork: openAppArtwork(app.id) ?? artcraftIcons[app.id],
    });
    ids.add(app.id);
  }
  catalogs.set(workspaces, entries);
  return entries;
}

function installed(entry: AppTagEntry) {
  return "profileId" in entry
    ? !isWorkspaceApp(entry) ||
        !firstPartyStoreApps.has(entry.catalogId ?? "") ||
        isWorkspaceInstalled(entry)
    : isAppInstalled(entry.appId);
}

export function composerAppItems(
  workspaces: readonly ShellAppEntry[],
  query: string,
  label: string,
) {
  const entries = composerApps(workspaces);
  if (entries === workspaces) return appTagMenuItems(entries, query, label);
  const eligible = entries.filter((entry) => {
    if ("profileId" in entry || installed(entry)) return true;
    const app = editors.find((app) => app.id === entry.appId);
    return app && (canGet(app) || canImportEditor(app));
  });
  const ranked = eligible.toSorted((a, b) => Number(installed(b)) - Number(installed(a)));
  return appTagMenuItems(ranked, query, label).map((item) => {
    if (item.match.header === "") return { ...item, match: { ...item.match, header: label } };
    return item;
  });
}

export function explicitAppOpen(prompt: string) {
  if (!readLauncherPreview()) return;
  const tags = collectAppTags(prompt);
  const tag = tags[0];
  if (
    tags.length !== 1 ||
    !tag ||
    !/^\s*(?:please\s+)?(?:open|launch|show)\s+$/iu.test(prompt.slice(0, tag.start)) ||
    !/^\s*[.!]?\s*$/u.test(prompt.slice(tag.end))
  )
    return;
  const entry = appEntryForTag(composerApps(workspaceAppEntries()), tag.app);
  if (entry && entry.displayName === tag.name && workspaceRpcAppId(entry) === tag.app) return entry;
}

export async function openTaggedApp(
  entry: AppTagEntry,
  ref: ScopedThreadRef | null,
  current: () => boolean,
) {
  if (!current()) return;
  if (!readLauncherPreview() && "profileId" in entry) {
    await openWorkspaceApp(entry, "panel");
    return;
  }
  if (!installed(entry)) return "store";
  if ("profileId" in entry) {
    await openWorkspaceApp(entry, "panel", { persist: false, canCommit: current });
  } else if (ref) {
    await acquireFromChat(ref, entry.appId, "open", current);
  }
}
