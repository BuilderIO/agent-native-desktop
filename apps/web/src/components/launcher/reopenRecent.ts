import { parseScopedThreadKey, scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { AnyRouter } from "@tanstack/react-router";
import { isLiveAppChat } from "~/lib/appChat.logic";
import { openModChat } from "./modAppChat";
import { threadSelection, useLauncherThreads } from "~/launcherThreadTabs";
import { readThreadShells, resolveAppChatThread } from "~/state/entities";
import { launchTab } from "./appThread";
import { editors } from "./library";
import { matchRecentApp, type RecentApp } from "./recentApps";

export type ReopenRecentResult =
  | { status: "opened"; detail: string }
  | { status: "choose"; choices: { id: string; name: string }[] }
  | { status: "none" | "unavailable" };

/** The sidebar's Recent: app chats that are still open, with what the catalog says about each app. */
function recentApps(
  environmentId: EnvironmentId,
  threads: ReturnType<typeof readThreadShells>,
): RecentApp[] {
  const launcherThreads = useLauncherThreads.getState();
  return threads.flatMap((thread) => {
    if (thread.environmentId !== environmentId || !isLiveAppChat(thread)) return [];
    const key = scopedThreadKey({ environmentId, threadId: thread.id });
    const tab = launchTab(key) ?? (thread.originApp ? `workspace:${thread.originApp}` : undefined);
    if (!tab) return [];
    const editor = tab.startsWith("editor:")
      ? editors.find((candidate) => `editor:${candidate.id}` === tab)
      : undefined;
    return [
      {
        id: key,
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
  router: AnyRouter,
  isCurrent: () => boolean,
): Promise<ReopenRecentResult> {
  let threads;
  if (input.id) {
    const ref = parseScopedThreadKey(input.id);
    if (!ref || ref.environmentId !== environmentId) return { status: "none" };
    const shell = await resolveAppChatThread(ref);
    if (shell === undefined || !isCurrent()) return { status: "unavailable" };
    threads = shell ? [shell] : [];
  } else threads = readThreadShells();
  const recent = recentApps(environmentId, threads);
  const match = matchRecentApp(input, recent);
  if (match.kind === "none") return { status: "none" };
  if (match.kind === "choose")
    return { status: "choose", choices: match.apps.map(({ id, name }) => ({ id, name })) };
  const ref = parseScopedThreadKey(match.app.id);
  if (!ref || !isCurrent()) return { status: "unavailable" };
  await openModChat(router, ref);
  return threadSelection.current === match.app.id
    ? { status: "opened", detail: match.app.name }
    : { status: "unavailable" };
}
