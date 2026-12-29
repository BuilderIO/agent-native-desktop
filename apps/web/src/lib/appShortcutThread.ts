import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import type { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import { DraftId, type DraftSessionState } from "../composerDraftStore";
import type { LauncherThread } from "../launcherThreadTabs";
import type { ThreadRouteTarget } from "../threadRoutes";

type ShortcutThread = Pick<
  EnvironmentThreadShell,
  | "environmentId"
  | "id"
  | "originApp"
  | "pinnedAt"
  | "lastVisitedAt"
  | "updatedAt"
  | "deletedAt"
  | "archivedAt"
  | "settledOverride"
  | "createdAt"
> & {
  readonly lineage?: EnvironmentThreadShell["lineage"];
  readonly projectId?: ProjectId | undefined;
  readonly latestUserMessageAt?: string | null | undefined;
  readonly latestUserAuthoredMessageAt?: string | null | undefined;
  readonly latestRun?:
    | Pick<
        NonNullable<EnvironmentThreadShell["latestRun"]>,
        "requestedAt" | "startedAt" | "completedAt"
      >
    | null
    | undefined;
};
type ShortcutDraft = Pick<
  DraftSessionState,
  "environmentId" | "threadId" | "promotedTo" | "originApp" | "createdAt"
> & { readonly projectId?: ProjectId | undefined };

/** A default app open resumes a conversation only while it saw real work this recently. */
export const APP_THREAD_RESUME_WINDOW_MS = 12 * 60 * 60 * 1000;

/** Messages and runs only: opening, pinning or background bookkeeping never count as activity. */
export function threadMeaningfulActivityAt(thread: ShortcutThread) {
  const times = [
    thread.latestUserAuthoredMessageAt,
    thread.latestUserMessageAt,
    thread.latestRun?.requestedAt,
    thread.latestRun?.startedAt,
    thread.latestRun?.completedAt,
    thread.createdAt,
  ].map((value) => (value ? Date.parse(value) : Number.NaN));
  return Math.max(0, ...times.filter(Number.isFinite));
}

export function resolveAppShortcutThread(
  input: {
    environmentId: EnvironmentId;
    appKey: string;
    projectId?: ProjectId;
    buildThread?: string | null | undefined;
    savedThread?: string | null | undefined;
    editor?: boolean;
    /** When set, a chat with no meaningful activity in the last 12 hours is not resumed. */
    resumeWindow?: { now: number };
    launchTab?: (key: string) => string | undefined;
    threads: readonly ShortcutThread[];
    drafts: Readonly<Record<string, ShortcutDraft>>;
    launcherThreads: ReadonlyMap<string, LauncherThread>;
  } & (
    | { source: "launcher" }
    | { source: "shortcut"; lastApp: (key: string) => string | null | undefined }
  ),
) {
  const { environmentId, appKey, launcherThreads } = input;
  let best: { key: string; target: ThreadRouteTarget; pinned: boolean; visited: number } | null =
    null;
  const matches = (key: string, originApp: string | null | undefined, draft = false) => {
    const tab = input.editor ? `editor:${appKey}` : `workspace:${appKey}`;
    const original = input.launchTab?.(key);
    if (original === tab) return true;
    // Only a legacy draft can identify its original editor by the first live tab.
    if (input.editor) return !original && draft && launcherThreads.get(key)?.tabs[0] === tab;
    if (originApp === appKey && !original) return true;
    // My Apps reopens the app’s own conversation. Only a native shortcut can
    // follow a secondary tab or the last pane shown beside another chat.
    if (input.source === "launcher" || input.resumeWindow) return false;
    const saved = launcherThreads.get(key);
    return saved ? saved.tabs.includes(`workspace:${appKey}`) : input.lastApp(key) === appKey;
  };
  const appThread = input.buildThread ?? input.savedThread;
  if ((input.buildThread !== undefined || input.savedThread !== undefined) && input.projectId) {
    for (const thread of input.threads) {
      if (
        thread.environmentId !== environmentId ||
        thread.projectId !== input.projectId ||
        thread.deletedAt ||
        (input.savedThread !== undefined &&
          (thread.archivedAt || thread.settledOverride === "settled"))
      )
        continue;
      const threadRef = { environmentId, threadId: thread.id };
      const key = scopedThreadKey(threadRef);
      const saved = input.savedThread !== undefined;
      const pinned = saved && thread.pinnedAt != null;
      if (key !== appThread) {
        if (thread.lineage?.parentThreadId || (!thread.latestRun && !pinned)) continue;
        if (saved ? !matches(key, thread.originApp) : appThread != null) continue;
      }
      if (best?.pinned && !pinned) continue;
      const visited = saved
        ? Math.max(
            threadMeaningfulActivityAt(thread),
            launcherThreads.get(key)?.visitedAt ?? 0,
            thread.lastVisitedAt ? Date.parse(thread.lastVisitedAt) : 0,
          )
        : threadMeaningfulActivityAt(thread);
      if (!best || best.pinned !== pinned || visited > best.visited)
        best = { key, target: { kind: "server", threadRef }, pinned, visited };
    }
    // A kept app whose original chat was removed can reuse a later launcher chat.
    if (best || input.buildThread !== undefined) return best;
  }
  for (const thread of input.threads) {
    if (
      thread.environmentId !== environmentId ||
      (input.projectId !== undefined && thread.projectId !== input.projectId) ||
      thread.archivedAt ||
      thread.deletedAt ||
      thread.settledOverride === "settled"
    )
      continue;
    const pinned = !input.resumeWindow && thread.pinnedAt != null;
    if (best?.pinned && !pinned) continue;
    const threadRef = { environmentId, threadId: thread.id };
    const key = scopedThreadKey(threadRef);
    if (!matches(key, thread.originApp)) continue;
    const activity = input.resumeWindow && threadMeaningfulActivityAt(thread);
    if (
      input.resumeWindow &&
      (!activity || input.resumeWindow.now - activity > APP_THREAD_RESUME_WINDOW_MS)
    )
      continue;
    const visited =
      activity ??
      Math.max(
        launcherThreads.get(key)?.visitedAt ?? 0,
        Date.parse(thread.lastVisitedAt ?? thread.updatedAt),
      );
    if (!best || best.pinned !== pinned || visited > best.visited) {
      best = { key, target: { kind: "server", threadRef }, pinned, visited };
    }
  }
  if (best?.pinned) return best;
  for (const [id, draft] of Object.entries(input.drafts)) {
    if (
      draft.environmentId !== environmentId ||
      (input.projectId !== undefined && draft.projectId !== input.projectId) ||
      draft.promotedTo
    )
      continue;
    const key = scopedThreadKey({ environmentId, threadId: draft.threadId });
    if (!matches(key, draft.originApp, true)) continue;
    const visited = launcherThreads.get(key)?.visitedAt ?? Date.parse(draft.createdAt);
    if (!best || visited > best.visited)
      best = { key, target: { kind: "draft", draftId: DraftId.make(id) }, pinned: false, visited };
  }
  return best;
}
