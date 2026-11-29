export interface LocalBrowserTab {
  readonly id: string;
  /** Empty for a new tab, which shows the new tab page. */
  readonly url: string;
  readonly title: string;
}

export interface LocalBrowserTabs {
  readonly tabs: ReadonlyArray<LocalBrowserTab>;
  readonly activeTabId: string | null;
}

export const MAX_LOCAL_BROWSER_TABS = 24;
export const NO_LOCAL_BROWSER_TABS: LocalBrowserTabs = { tabs: [], activeTabId: null };

export function activeLocalBrowserTab(state: LocalBrowserTabs): LocalBrowserTab | null {
  return state.tabs.find((tab) => tab.id === state.activeTabId) ?? null;
}

/** Adds a tab and makes it the one on screen. Past the limit the oldest tab makes room. */
export function openLocalBrowserTab(
  state: LocalBrowserTabs,
  input: { readonly id: string; readonly url?: string },
): LocalBrowserTabs {
  const tab: LocalBrowserTab = { id: input.id, url: input.url ?? "", title: "" };
  const oldest = state.tabs.findIndex((candidate) => candidate.id !== state.activeTabId);
  const kept =
    state.tabs.length >= MAX_LOCAL_BROWSER_TABS && oldest >= 0
      ? state.tabs.filter((_, index) => index !== oldest)
      : state.tabs;
  return { tabs: [...kept, tab], activeTabId: tab.id };
}

export function selectLocalBrowserTab(state: LocalBrowserTabs, id: string): LocalBrowserTabs {
  return state.tabs.some((tab) => tab.id === id) ? { ...state, activeTabId: id } : state;
}

/** The tab to the right takes over, else the one to the left; closing the last tab leaves none. */
export function closeLocalBrowserTab(state: LocalBrowserTabs, id: string): LocalBrowserTabs {
  const index = state.tabs.findIndex((tab) => tab.id === id);
  if (index < 0) return state;
  const tabs = state.tabs.filter((tab) => tab.id !== id);
  if (state.activeTabId !== id) return { ...state, tabs };
  return { tabs, activeTabId: (tabs[index] ?? tabs[index - 1])?.id ?? null };
}

/** Keeps only `keepId` open and active; unchanged if `keepId` is not open. */
export function closeOtherLocalBrowserTabs(
  state: LocalBrowserTabs,
  keepId: string,
): LocalBrowserTabs {
  const kept = state.tabs.find((tab) => tab.id === keepId);
  if (kept === undefined) return state;
  if (state.tabs.length === 1 && state.activeTabId === keepId) return state;
  return { tabs: [kept], activeTabId: keepId };
}

/** Returns the adjacent tab id (`-1` previous, `1` next) wrapping around when multiple tabs exist. */
export function adjacentLocalBrowserTabId(state: LocalBrowserTabs, delta: -1 | 1): string | null {
  if (state.tabs.length <= 1) return null;
  const currentIndex = state.tabs.findIndex((tab) => tab.id === state.activeTabId);
  if (currentIndex < 0) return state.tabs[0]?.id ?? null;
  const nextIndex = (currentIndex + delta + state.tabs.length) % state.tabs.length;
  return state.tabs[nextIndex]?.id ?? null;
}

export function updateLocalBrowserTab(
  state: LocalBrowserTabs,
  id: string,
  patch: { readonly url?: string; readonly title?: string },
): LocalBrowserTabs {
  const current = state.tabs.find((tab) => tab.id === id);
  if (current === undefined) return state;
  const url = patch.url ?? current.url;
  const title = patch.title ?? current.title;
  if (url === current.url && title === current.title) return state;
  return {
    ...state,
    // A page that has not titled itself yet must not keep the previous page's title.
    tabs: state.tabs.map((tab) =>
      tab.id === id
        ? { ...tab, url, title: url === current.url ? title : (patch.title ?? "") }
        : tab,
    ),
  };
}

export function isLocalBrowserTabs(value: unknown): value is LocalBrowserTabs {
  const state = value as LocalBrowserTabs | null;
  if (!Array.isArray(state?.tabs)) return false;
  const ids = new Set<string>();
  for (const tab of state.tabs as ReadonlyArray<LocalBrowserTab | null>) {
    if (
      typeof tab?.id !== "string" ||
      typeof tab.url !== "string" ||
      typeof tab.title !== "string" ||
      ids.has(tab.id)
    ) {
      return false;
    }
    ids.add(tab.id);
  }
  return state.activeTabId === null || ids.has(state.activeTabId as string);
}
