import { act, useImperativeHandle, type ReactNode, type Ref } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";

const { Children, probe } = vi.hoisted(() => ({
  Children: ({ children }: { children?: ReactNode }) => <>{children}</>,
  probe: {
    bar: null as null | {
      onSubmit: (value: string) => void;
      url: string;
    },
    mounted: [] as string[],
    loaded: [] as string[],
    reportPage: null as null | ((page: Record<string, unknown>) => void),
    suggestions: [] as string[],
  },
}));

vi.mock("react-native", () => ({ View: Children }));
vi.mock("react-native-safe-area-context", () => ({ SafeAreaView: Children }));
vi.mock("@react-navigation/native", () => ({ useNavigation: () => ({ goBack: vi.fn() }) }));
vi.mock("../../../components/ui/Dialog", () => ({ alert: vi.fn() }));
vi.mock("../../../components/ui/EmptyState", () => ({ EmptyState: () => null }));
vi.mock("../../../components/ui/Menu", () => ({ Menu: Children }));
vi.mock("../../settings/appearance/AppearancePreferencesProvider", () => ({
  useAppearancePreferences: () => ({ themeVariables: {} }),
}));
vi.mock("../BrowserBar", () => ({
  RoundButton: () => null,
  BrowserChrome: (props: {
    bar: { onSubmit: (value: string) => void; url: string };
    children: (page: { topInset: number; onScrollDirection: () => void }) => ReactNode;
  }) => {
    probe.bar = props.bar;
    return <>{props.children({ topInset: 0, onScrollDirection: () => {} })}</>;
  },
}));
vi.mock("../TunnelWebView", () => ({
  TunnelWebView: (props: {
    ref?: Ref<{ loadUrl: (url: string) => Promise<void> }>;
    url: string;
    onNavigationChange: (page: Record<string, unknown>) => void;
  }) => {
    useImperativeHandle(props.ref, () => ({
      loadUrl: async (url: string) => void probe.loaded.push(url),
    }));
    probe.reportPage = props.onNavigationChange;
    if (!probe.mounted.includes(props.url)) probe.mounted.push(props.url);
    return null;
  },
}));
vi.mock("./LocalBrowserNewTab", () => ({ LocalBrowserNewTab: () => null }));
vi.mock("./LocalBrowserSuggestions", () => ({
  LocalBrowserSuggestions: (props: { suggestions: ReadonlyArray<{ url: string }> }) => {
    probe.suggestions = props.suggestions.map((suggestion) => suggestion.url);
    return null;
  },
}));
vi.mock("./useAiBrowserFlags", () => ({ useAiBrowserFlags: () => ({ pageContext: true }) }));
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

import { LocalBrowserScreen } from "./LocalBrowserScreen";
import { localBrowserStore } from "./localBrowser";

it("opens a first tab empty, mounts the webview on the first address, then navigates the same webview", async () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  const root = createRoot(document.createElement("div"));
  try {
    await act(async () => root.render(<LocalBrowserScreen onClose={() => {}} />));
    expect(localBrowserStore.getSnapshot().tabs.tabs).toHaveLength(1);
    expect(probe.mounted).toEqual([]);

    act(() => probe.bar?.onSubmit("example.com/docs"));
    expect(probe.mounted).toEqual(["https://example.com/docs"]);
    expect(localBrowserStore.getSnapshot().tabs.tabs[0]?.url).toBe("https://example.com/docs");

    act(() => probe.bar?.onSubmit("https://rust-lang.org/"));
    expect(probe.mounted).toEqual(["https://example.com/docs"]);
    expect(probe.loaded).toEqual(["https://rust-lang.org/"]);

    act(() => probe.bar?.onSubmit("mailto:someone@example.com"));
    expect(probe.loaded).toEqual(["https://rust-lang.org/"]);
  } finally {
    act(() => root.unmount());
  }
});

it("records a page in history once it has finished loading, with its own title", async () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  const root = createRoot(document.createElement("div"));
  try {
    await act(async () => root.render(<LocalBrowserScreen onClose={() => {}} />));
    const before = localBrowserStore.getSnapshot().history.length;

    act(() =>
      probe.reportPage?.({
        url: "https://news.example.org/story",
        title: "The previous page",
        loading: true,
        canGoBack: true,
        canGoForward: false,
      }),
    );
    expect(localBrowserStore.getSnapshot().history).toHaveLength(before);

    act(() =>
      probe.reportPage?.({
        url: "https://news.example.org/story",
        title: "The story",
        loading: false,
        canGoBack: true,
        canGoForward: false,
      }),
    );
    const [latest] = localBrowserStore.getSnapshot().history;
    expect(latest?.url).toBe("https://news.example.org/story");
    expect(latest?.title).toBe("The story");
  } finally {
    act(() => root.unmount());
  }
});
