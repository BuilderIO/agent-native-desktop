import {
  shellAppKey,
  useWorkspaceApp,
  useWorkspaceAppCache,
  useInstalledWorkspaceAppEntries,
  type ShellAppEntry,
} from "@agent-native/shell";
import type { ArtcraftApp } from "@agent-native/shell/artcraftCatalog";
import { threadAppKeyForRoute } from "~/appChatStore";
import { useThreadRouteTarget } from "~/hooks/useThreadRouteTarget";
import { useLauncherThreads, type LauncherTabKey } from "~/launcherThreadTabs";
import { useLauncherPreview } from "~/lib/appLauncher";
import { useFigcraftTabs, type FigcraftDocument } from "./FigcraftTabs";
import { editors, useLibrary } from "./library";

export type Tab = { app: ArtcraftApp | ShellAppEntry; doc?: FigcraftDocument };

export function tabKey(app: ArtcraftApp | ShellAppEntry): LauncherTabKey {
  return "appId" in app ? `workspace:${shellAppKey(app)}` : `editor:${app.id}`;
}

/** The + follows the last visible tab, even when an earlier tab is active. */
export function useLauncherTabOrder() {
  const { active, tabs, library } = useLibrary();
  const thread = useThreadRouteTarget();
  const launcher = useLauncherPreview();
  const owner = launcher && thread ? threadAppKeyForRoute(thread) : null;
  const owned = useLauncherThreads((threads) => (owner ? threads.get(owner) : undefined));
  const selected = useWorkspaceApp();
  const cache = useWorkspaceAppCache();
  const installed = useInstalledWorkspaceAppEntries();
  const activeTab = !selected ? tabs.find((t) => t.app.id === active) : undefined;
  const current = activeTab?.app;

  const selectedKey = selected ? shellAppKey(selected) : current?.id;
  const figcraft = useFigcraftTabs();
  // The shell cache is in recency order. Keep tabs in a stable position as focus changes.
  const apps = cache.filter((item) => item.lastUsed > 0).map((item) => item.entry);
  if (selected && !apps.some((entry) => shellAppKey(entry) === selectedKey)) apps.push(selected);
  apps.sort((a, b) => a.displayName.localeCompare(b.displayName));
  const available = [...apps, ...tabs.map(({ app }) => app)];
  const focused = selected ?? current;
  const key = focused && tabKey(focused);
  // A picker launch can focus the new guest before the route records its tab.
  // Style chats skip route recording, but still own their previous tabs.
  const keys =
    owned && key && !owned.tabs.includes(key) && !key.startsWith("editor:photo-copy-")
      ? [...owned.tabs, key]
      : owned?.tabs;
  // A restored background tab has no mounted guest until it is selected.
  const visible = keys
    ? keys.flatMap((key) => {
        const app =
          available.find((candidate) => tabKey(candidate) === key) ??
          installed.find((candidate) => tabKey(candidate) === key) ??
          editors.find((candidate) => tabKey(candidate) === key && library.installed[candidate.id]);
        return app ? [app] : [];
      })
    : available.filter((app) => !owner || tabKey(app) === key);
  const ordered: Tab[] = [];
  for (const app of visible) {
    if (!("appId" in app) && app.id === "figcraft" && figcraft)
      ordered.push(...figcraft.documents.map((doc) => ({ app, doc })));
    else ordered.push({ app });
  }
  return { thread, owner, owned, selected, activeTab, current, selectedKey, figcraft, ordered };
}
