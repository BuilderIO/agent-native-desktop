import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { create } from "zustand";

// A mounted guest is a resource, not a tab. Several conversations can refer to
// one guest without inheriting one another's tab strip or closing its document.
export type LauncherTabKey = `editor:${string}` | `workspace:${string}`;
export type LauncherThread = {
  readonly name?: string;
  readonly nameSource?: LauncherTabKey;
  readonly visitedAt?: number;
  readonly tabs: readonly LauncherTabKey[];
  readonly active: LauncherTabKey | null;
  readonly hiddenTab?: LauncherTabKey | undefined;
  readonly chat: boolean;
};

// Live references can include window-local documents, unlike the saved layout.
export const useLauncherThreads = create<ReadonlyMap<string, LauncherThread>>(() => new Map());

export function showThreadTab(
  key: string,
  tab: LauncherTabKey,
  chat: boolean,
  name?: string,
  initialTabs: readonly LauncherTabKey[] = [],
) {
  const threads = useLauncherThreads.getState();
  const previous = threads.get(key);
  const updateName =
    name && name !== previous?.name && (!previous?.name || previous.nameSource === tab);
  if (previous?.active === tab && previous.chat === chat && !updateName) return;
  const tabs = previous?.tabs ?? initialTabs;
  useLauncherThreads.setState(
    new Map(threads).set(key, {
      ...previous,
      visitedAt: Date.now(),
      ...(updateName
        ? { name, ...(tab.startsWith("editor:local:") ? { nameSource: tab } : {}) }
        : {}),
      tabs: tabs.includes(tab) ? tabs : [...tabs, tab],
      active: tab,
      hiddenTab: undefined,
      chat,
    }),
    true,
  );
}

// Capture the strip at the click. The draft is created asynchronously.
// A new chat gets the same open apps, but no messages or composer contents.
export function copyTabsForNewChat(key: string | null, environmentId: EnvironmentId) {
  if (!key) return {};
  const source = useLauncherThreads.getState().get(key) ?? { tabs: [], active: null, chat: true };
  return {
    onFreshDraft(threadId: ThreadId) {
      const destination = scopedThreadKey({ environmentId, threadId });
      const threads = new Map(useLauncherThreads.getState());
      // Even an empty strip owns its draft when the project's current draft changes.
      if (!threads.has(key)) threads.set(key, source);
      useLauncherThreads.setState(
        threads.set(destination, {
          ...source,
          visitedAt: Date.now(),
          tabs: [...source.tabs],
          chat: true,
        }),
        true,
      );
    },
  };
}

export function visitThreadTabs(key: string, saved: LauncherThread) {
  const threads = useLauncherThreads.getState();
  useLauncherThreads.setState(new Map(threads).set(key, { ...saved, visitedAt: Date.now() }), true);
}

export function hideThreadTabs(key: string) {
  const threads = useLauncherThreads.getState();
  const previous = threads.get(key);
  if (!previous?.active) return;
  useLauncherThreads.setState(
    new Map(threads).set(key, {
      ...previous,
      hiddenTab: previous.active,
      active: null,
      chat: true,
    }),
    true,
  );
}

export function tabUsedElsewhere(key: string, tab: LauncherTabKey) {
  for (const [owner, thread] of useLauncherThreads.getState()) {
    if (owner !== key && thread.tabs.includes(tab)) return true;
  }
  return false;
}

export function forgetThreadTab(key: string, tab: LauncherTabKey) {
  const threads = useLauncherThreads.getState();
  const previous = threads.get(key);
  if (!previous?.tabs.includes(tab)) return;
  const tabs = previous.tabs.filter((entry) => entry !== tab);
  const next = new Map(threads);
  // An empty strip is deliberate. Falling back to the launch app would reopen a closed tab.
  next.set(key, {
    ...previous,
    tabs,
    active: previous.active === tab ? (tabs.at(-1) ?? null) : previous.active,
  });
  useLauncherThreads.setState(next, true);
}

// The route lifecycle and lazy layout share one live selection across split modules.
export const threadSelection: {
  current: string | null;
  fromHome: string | null;
  shortcut: string | null;
  restore: string | null;
} = {
  fromHome: null,
  restore: null,
  current: null,
  shortcut: null,
};
