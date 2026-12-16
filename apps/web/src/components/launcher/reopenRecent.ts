import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { EnvironmentId } from "@t3tools/contracts";
import { readThreadLayout } from "~/appChatStore";
import { useLauncherThreads, visitThreadTabs } from "~/launcherThreadTabs";
import { readThreadShells } from "~/state/entities";
import { launchTab } from "./appThread";
import { editors } from "./library";
import { matchRecentApp, type RecentApp } from "./recentApps";

export type ReopenRecentResult =
  | { status: "opened"; detail: string }
  | { status: "choose"; choices: { id: string; name: string }[] }
  | { status: "none" };

/** The sidebar's Recent: app chats that are still open, with what the catalog says about each app. */
function recentApps(environmentId: EnvironmentId): (RecentApp & { threadId: string })[] {
  const launcherThreads = useLauncherThreads.getState();
  return readThreadShells().flatMap((thread) => {
    if (
      thread.environmentId !== environmentId ||
      thread.archivedAt ||
      thread.deletedAt ||
      thread.settledOverride === "settled"
    )
      return [];
    const key = scopedThreadKey({ environmentId, threadId: thread.id });
    const tab = launchTab(key) ?? (thread.originApp ? `workspace:${thread.originApp}` : undefined);
    if (!tab) return [];
    const editor = tab.startsWith("editor:")
      ? editors.find((candidate) => `editor:${candidate.id}` === tab)
      : undefined;
    return [
      {
        id: key,
        threadId: thread.id,
        name: editor?.name ?? launcherThreads.get(key)?.name ?? thread.title,
        title: thread.title,
        about: editor ? [editor.category, editor.summary] : [],
        visitedAt: Math.max(
          launcherThreads.get(key)?.visitedAt ?? 0,
          Date.parse(thread.lastVisitedAt ?? thread.updatedAt),
        ),
      },
    ];
  });
}

/** Reopens a Recent item the way a click on it does: restore its saved tabs, then go to its chat. */
export async function reopenRecentApp(
  input: { query?: string | undefined; id?: string | undefined },
  environmentId: EnvironmentId,
  navigate: (ref: { environmentId: EnvironmentId; threadId: string }) => Promise<void>,
): Promise<ReopenRecentResult> {
  const recent = recentApps(environmentId);
  const match = matchRecentApp(input, recent);
  if (match.kind === "none") return { status: "none" };
  if (match.kind === "choose")
    return { status: "choose", choices: match.apps.map(({ id, name }) => ({ id, name })) };
  const target = recent.find((candidate) => candidate.id === match.app.id)!;
  const saved = readThreadLayout(target.id);
  if (saved && !useLauncherThreads.getState().has(target.id)) visitThreadTabs(target.id, saved);
  await navigate({ environmentId, threadId: target.threadId });
  return { status: "opened", detail: target.name };
}
