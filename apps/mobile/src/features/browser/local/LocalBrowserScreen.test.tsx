import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";

const { Children, probe } = vi.hoisted(() => ({
  Children: ({ children }: { children?: ReactNode }) => <>{children}</>,
  probe: {
    chrome: null as null | {
      onSubmit: (value: string) => void;
      onOpenTabGrid: () => void;
      onCycleTab: (delta: -1 | 1) => void;
      onMenuAction: (id: string) => void;
      url: string;
      tabCount: number;
      compact: boolean;
      onExpand: () => void;
    },
    mountedUrls: [] as string[],
    navCallback: null as null | ((nav: Record<string, unknown>) => void),
    onScroll: null as null | ((event: unknown) => void),
    suggestions: [] as string[],
    tabGridVisible: false,
    librarySection: null as string | null,
    findVisible: false,
  },
}));

vi.mock("expo-clipboard", () => ({ setStringAsync: vi.fn(async () => {}) }));
vi.mock("expo-haptics", () => ({
  selectionAsync: vi.fn(async () => {}),
  impactAsync: vi.fn(async () => {}),
  ImpactFeedbackStyle: { Light: "light" },
}));
vi.mock("react-native", () => ({
  Platform: { OS: "ios" },
  Share: { share: vi.fn(async () => ({ action: "sharedAction" })) },
  View: Children,
}));
vi.mock("react-native-view-shot", () => ({
  captureRef: vi.fn(async () => "file:///tmp/tab-thumb.jpg"),
}));
vi.mock("react-native-webview", () => ({
  WebView: (props: {
    readonly source: { readonly uri: string };
    readonly onNavigationStateChange?: (nav: Record<string, unknown>) => void;
    readonly onScroll?: (event: unknown) => void;
  }) => {
    probe.navCallback = props.onNavigationStateChange ?? null;
    probe.onScroll = props.onScroll ?? null;
    if (!probe.mountedUrls.includes(props.source.uri)) probe.mountedUrls.push(props.source.uri);
    return null;
  },
}));
vi.mock("@react-navigation/native", () => ({ useNavigation: () => ({ goBack: vi.fn() }) }));
vi.mock("../../../components/ui/Dialog", () => ({ alert: vi.fn() }));
vi.mock("../../../components/ui/AppText", () => ({ AppText: Children }));
vi.mock("../../../components/ui/EmptyState", () => ({ EmptyState: () => null }));
vi.mock("./SiteBadge", () => ({ SiteBadge: () => null }));
vi.mock("../../settings/appearance/AppearancePreferencesProvider", () => ({
  useAppearancePreferences: () => ({ themeAppearance: "dark", themeVariables: {} }),
}));
vi.mock("./LocalBrowserChrome", () => ({
  LocalBrowserChrome: (props: {
    readonly url: string;
    readonly tabCount: number;
    readonly compact: boolean;
    readonly onExpand: () => void;
    readonly onSubmit: (value: string) => void;
    readonly onOpenTabGrid: () => void;
    readonly onCycleTab: (delta: -1 | 1) => void;
    readonly onMenuAction: (id: string) => void;
  }) => {
    probe.chrome = props;
    return null;
  },
}));
vi.mock("./LocalBrowserNewTab", () => ({ LocalBrowserNewTab: () => null }));
vi.mock("./LocalBrowserSuggestions", () => ({
  LocalBrowserSuggestions: (props: { readonly suggestions: ReadonlyArray<{ url: string }> }) => {
    probe.suggestions = props.suggestions.map((suggestion) => suggestion.url);
    return null;
  },
}));
vi.mock("./LocalBrowserTabGrid", () => ({
  LocalBrowserTabGrid: () => {
    probe.tabGridVisible = true;
    return null;
  },
}));
vi.mock("./LocalBrowserLibrarySheet", () => ({
  LocalBrowserLibrarySheet: (props: { readonly initialSection: string }) => {
    probe.librarySection = props.initialSection;
    return null;
  },
}));
vi.mock("./LocalBrowserFindBar", () => ({
  LocalBrowserFindBar: () => {
    probe.findVisible = true;
    return null;
  },
}));
vi.mock("./useAiBrowserFlags", () => ({
  useAiBrowserFlags: () => ({ enabled: true, pageContext: true }),
}));
vi.mock("./useAskAboutPage", () => ({
  useAskAboutPage: () => ({ available: false, ask: vi.fn() }),
}));
vi.mock("./localBrowser", async () => {
  const { createLocalBrowserStore } =
    await vi.importActual<typeof import("./localBrowserStore")>("./localBrowserStore");
  const { useSyncExternalStore } = await import("react");
  let count = 0;
  const store = createLocalBrowserStore({
    storage: { load: async () => null, save: async () => {} },
    newId: () => `id-${++count}`,
  });
  return {
    localBrowserStore: store,
    useLocalBrowser: () =>
      useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot),
  };
});

import { getAppSurfaceChromeCollapsed } from "../../workspace-apps/appViewSurface";
import type { PaneGuest } from "../../workspace-apps/paneRequest";
import { LocalBrowserScreen } from "./LocalBrowserScreen";
import { localBrowserStore } from "./localBrowser";

it("opens tabs, navigates WebView, exposes Tab Grid / Library / Find, and reports live page context to Agent Native chat", async () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  const guestHolder: { current: PaneGuest | null } = { current: null };
  const root = createRoot(document.createElement("div"));
  try {
    await act(async () =>
      root.render(
        <LocalBrowserScreen
          embedded
          onRegisterGuest={(guest) => {
            guestHolder.current = guest;
          }}
        />,
      ),
    );
    expect(localBrowserStore.getSnapshot().tabs.tabs).toHaveLength(1);
    expect(probe.mountedUrls).toEqual([]);

    // Navigate to a URL
    act(() => probe.chrome?.onSubmit("example.com/docs"));
    expect(probe.mountedUrls).toEqual(["https://example.com/docs"]);

    // Page finishes loading → records history + title
    act(() =>
      probe.navCallback?.({
        url: "https://example.com/docs",
        title: "Example Docs",
        loading: false,
        canGoBack: false,
        canGoForward: false,
      }),
    );
    expect(localBrowserStore.getSnapshot().history[0]).toMatchObject({
      url: "https://example.com/docs",
      title: "Example Docs",
    });

    // Agent Native chat can read live browser context via registered guest
    const context = (await guestHolder.current?.evaluate("window.__anWorkspace.screen()")) as {
      readonly app: string;
      readonly url: string;
      readonly title: string;
      readonly tabs: ReadonlyArray<{ readonly url: string }>;
    };
    expect(context.app).toBe("browser");
    expect(context.url).toBe("https://example.com/docs");
    expect(context.title).toBe("Example Docs");
    expect(context.tabs).toHaveLength(1);

    // Scrolling down tucks both bars away; scrolling up, the top of the page, or a new tab restores them
    const scrollTo = (y: number) =>
      act(() =>
        probe.onScroll?.({
          nativeEvent: {
            contentOffset: { x: 0, y },
            contentSize: { width: 390, height: 4000 },
            layoutMeasurement: { width: 390, height: 700 },
          },
        }),
      );
    scrollTo(5);
    scrollTo(60);
    expect(getAppSurfaceChromeCollapsed()).toBe(true);
    expect(probe.chrome?.compact).toBe(true);
    scrollTo(400);
    scrollTo(370);
    expect(getAppSurfaceChromeCollapsed()).toBe(false);
    expect(probe.chrome?.compact).toBe(false);
    scrollTo(500);
    expect(getAppSurfaceChromeCollapsed()).toBe(true);
    act(() => probe.chrome?.onExpand());
    expect(getAppSurfaceChromeCollapsed()).toBe(false);
    scrollTo(520);
    expect(getAppSurfaceChromeCollapsed()).toBe(false);
    scrollTo(600);
    expect(getAppSurfaceChromeCollapsed()).toBe(true);
    scrollTo(8);
    expect(getAppSurfaceChromeCollapsed()).toBe(false);
    scrollTo(200);
    expect(getAppSurfaceChromeCollapsed()).toBe(true);

    // Open a second tab + cycle between tabs + open Tab Grid
    act(() => probe.chrome?.onMenuAction("new-tab"));
    expect(localBrowserStore.getSnapshot().tabs.tabs).toHaveLength(2);
    expect(probe.chrome?.tabCount).toBe(2);
    expect(getAppSurfaceChromeCollapsed()).toBe(false);

    act(() => probe.chrome?.onCycleTab(1));
    expect(localBrowserStore.getSnapshot().tabs.activeTabId).toBe("id-1");

    probe.tabGridVisible = false;
    act(() => probe.chrome?.onOpenTabGrid());
    expect(probe.tabGridVisible).toBe(true);

    // Open Bookmarks library & Find in Page
    probe.librarySection = null;
    act(() => probe.chrome?.onMenuAction("bookmarks"));
    expect(probe.librarySection).toBe("bookmarks");

    probe.findVisible = false;
    act(() => probe.chrome?.onMenuAction("find"));
    expect(probe.findVisible).toBe(true);
  } finally {
    act(() => root.unmount());
  }
});
