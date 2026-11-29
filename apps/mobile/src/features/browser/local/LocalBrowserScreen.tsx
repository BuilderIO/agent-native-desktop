import { useNavigation } from "@react-navigation/native";
import {
  isBookmarked,
  suggestOmnibox,
  type OmniboxSuggestion,
} from "@t3tools/shared/browserLibrary";
import { isPreviewUrlNormalizationError, resolveAddressBarInput } from "@t3tools/shared/preview";
import type { MenuAction } from "@react-native-menu/menu";
import * as Clipboard from "expo-clipboard";
import * as Haptics from "expo-haptics";
import { msg, useGT } from "gt-react-native";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import {
  Platform,
  Share,
  View,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
  type ViewInstance,
} from "react-native";
import { captureRef } from "react-native-view-shot";
import { WebView, type WebViewMessageEvent, type WebViewNavigation } from "react-native-webview";

import * as Dialog from "../../../components/ui/Dialog";
import { AppText } from "../../../components/ui/AppText";
import { EmptyState } from "../../../components/ui/EmptyState";
import { m } from "../../../i18n/messages";
import { useAppearancePreferences } from "../../settings/appearance/AppearancePreferencesProvider";
import {
  setAppSurfaceChromeCollapsed,
  setAppSurfaceOverlayOpen,
  useAppSurfaceChromeCollapsed,
} from "../../workspace-apps/appViewSurface";
import type { PaneGuest } from "../../workspace-apps/paneRequest";
import { createWebViewEvaluator } from "../../workspace-apps/webViewEvaluator";
import { LocalBrowserChrome } from "./LocalBrowserChrome";
import { LocalBrowserFindBar } from "./LocalBrowserFindBar";
import { LocalBrowserLibrarySheet, type BrowserLibrarySection } from "./LocalBrowserLibrarySheet";
import { LocalBrowserNewTab } from "./LocalBrowserNewTab";
import { LocalBrowserSuggestions } from "./LocalBrowserSuggestions";
import { LocalBrowserTabGrid } from "./LocalBrowserTabGrid";
import { SiteBadge } from "./SiteBadge";
import { formatAddressHost } from "./siteIdentity";
import { localBrowserStore, useLocalBrowser } from "./localBrowser";
import { activeLocalBrowserTab, type LocalBrowserTab } from "./localBrowserTabs";
import { useAiBrowserFlags } from "./useAiBrowserFlags";
import { useAskAboutPage } from "./useAskAboutPage";
import { initialScrollChromeTracker, nextScrollChrome } from "./scrollChrome";

const DESKTOP_SAFARI_UA =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.4 Safari/605.1.15";
const SAFE_CSS_COLOR = /^(#[0-9a-f]{3,8}|rgba?\(\s*[\d.,\s/]+\))$/i;

const SAMPLE_PAGE_COLOR_SCRIPT = `(function () {
  var meta = document.querySelector('meta[name="theme-color"]');
  if (meta && meta.content) {
    var c = meta.content.trim();
    if (/^(#[0-9a-f]{3,8}|rgba?\\(\\s*[\\d.,\\s/]+\\))$/i.test(c)) return c;
  }
  var pick = function (el) {
    if (!el) return null;
    var bg = getComputedStyle(el).backgroundColor;
    if (!bg || bg === "transparent" || bg === "rgba(0, 0, 0, 0)") return null;
    return bg;
  };
  return pick(document.body) || pick(document.documentElement) || null;
})()`;

function buildPageScreenScript(limit: number): string {
  // oxlint-disable-next-line t3code/no-untranslated-copy -- script injected into the page, not UI copy
  return `(function () {
    var text = (document.body && document.body.innerText ? document.body.innerText : "").replace(/\\s+/g, " ").trim();
    var clipped = text.slice(0, ${Math.max(500, Math.min(24_000, limit))});
    var links = Array.from(document.querySelectorAll("a[href]")).slice(0, 25).map(function (a) {
      return { text: (a.innerText || "").trim().slice(0, 80), href: a.href };
    }).filter(function (item) { return item.text.length > 0; });
    return {
      app: "browser",
      url: location.href,
      title: document.title || "",
      screen: "<untrusted_app_content>\\n" + clipped + "\\n</untrusted_app_content>",
      textLength: clipped.length,
      links: links,
      busy: document.readyState !== "complete",
      signIn: false
    };
  })()`;
}

// Kept outside the component: React Compiler cannot compile conditionals inside try/catch.
async function readPageScreen(
  evaluate: (expression: string) => Promise<unknown>,
): Promise<Record<string, unknown> | null> {
  try {
    const screenData = await evaluate(buildPageScreenScript(12_000));
    return screenData && typeof screenData === "object"
      ? (screenData as Record<string, unknown>)
      : null;
  } catch {
    // Pages that cannot execute script fall back to a metadata-only snapshot.
    return null;
  }
}

function buildFindScript(query: string, targetIndex: number): string {
  // oxlint-disable-next-line t3code/no-untranslated-copy -- script injected into the page, not UI copy
  return `(function () {
    var clear = function () {
      document.querySelectorAll("mark[data-t3-find]").forEach(function (el) {
        var parent = el.parentNode;
        if (!parent) return;
        parent.replaceChild(document.createTextNode(el.textContent || ""), el);
        parent.normalize();
      });
    };
    clear();
    var q = ${JSON.stringify(query.trim())};
    if (!q) return { total: 0, active: 0 };
    var lower = q.toLowerCase();
    var matches = [];
    var walker = document.createTreeWalker(document.body || document.documentElement, NodeFilter.SHOW_TEXT);
    var nodes = [];
    var node;
    while ((node = walker.nextNode())) {
      if (!node.parentElement) continue;
      var tag = node.parentElement.tagName;
      if (tag === "SCRIPT" || tag === "STYLE" || tag === "NOSCRIPT") continue;
      if ((node.nodeValue || "").toLowerCase().indexOf(lower) >= 0) nodes.push(node);
    }
    for (var i = 0; i < nodes.length && matches.length < 200; i++) {
      var textNode = nodes[i];
      var val = textNode.nodeValue || "";
      var idx = val.toLowerCase().indexOf(lower);
      while (idx >= 0 && matches.length < 200) {
        var matched = textNode.splitText(idx);
        var rest = matched.splitText(q.length);
        var mark = document.createElement("mark");
        mark.setAttribute("data-t3-find", "1");
        mark.style.backgroundColor = "rgba(250, 204, 21, 0.45)";
        mark.style.color = "inherit";
        mark.style.borderRadius = "2px";
        mark.textContent = matched.nodeValue || "";
        matched.parentNode.replaceChild(mark, matched);
        matches.push(mark);
        textNode = rest;
        val = textNode.nodeValue || "";
        idx = val.toLowerCase().indexOf(lower);
      }
    }
    if (matches.length === 0) return { total: 0, active: 0 };
    var active = ((${targetIndex} % matches.length) + matches.length) % matches.length;
    var activeEl = matches[active];
    activeEl.style.backgroundColor = "rgba(249, 115, 22, 0.85)";
    activeEl.style.color = "#ffffff";
    activeEl.scrollIntoView({ behavior: "smooth", block: "center" });
    return { total: matches.length, active: active };
  })()`;
}

export function LocalBrowserRouteScreen() {
  const navigation = useNavigation();
  const askAboutPage = useAskAboutPage();
  return <LocalBrowserScreen onClose={() => navigation.goBack()} askAboutPage={askAboutPage} />;
}

/**
 * Safari iOS 26 grade mobile browser: renders seamlessly inside Agent Native's companion surface
 * (with bottom chat bar + dock + live page context for the agent) or as a standalone route.
 */
export function LocalBrowserScreen(props: {
  readonly embedded?: boolean;
  readonly onClose?: () => void;
  readonly askAboutPage?: ReturnType<typeof useAskAboutPage>;
  readonly onPageColorChange?: (color: string | null) => void;
  readonly onRegisterGuest?: (guest: PaneGuest) => void;
}) {
  const browser = useLocalBrowser();
  const tab = activeLocalBrowserTab(browser.tabs);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- loading the saved file is an effect on the store, not React state
  useEffect(() => {
    void localBrowserStore.load();
  }, []);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- an empty browser opens a first tab once the saved tabs have loaded
  useEffect(() => {
    if (browser.loaded && tab === null) localBrowserStore.openTab();
  }, [browser.loaded, tab]);

  if (tab === null) return <View className="flex-1 bg-screen" />;

  return (
    <LocalBrowserWorkspace
      key={tab.id}
      tab={tab}
      embedded={props.embedded === true}
      onClose={props.onClose}
      askAboutPage={props.askAboutPage}
      onPageColorChange={props.onPageColorChange}
      onRegisterGuest={props.onRegisterGuest}
    />
  );
}

function LocalBrowserWorkspace(props: {
  readonly tab: LocalBrowserTab;
  readonly embedded: boolean;
  readonly onClose?: () => void;
  readonly askAboutPage?: ReturnType<typeof useAskAboutPage>;
  readonly onPageColorChange?: (color: string | null) => void;
  readonly onRegisterGuest?: (guest: PaneGuest) => void;
}) {
  const { tab, embedded, askAboutPage, onPageColorChange, onRegisterGuest } = props;
  const gt = useGT();
  const browser = useLocalBrowser();
  const flags = useAiBrowserFlags();
  const { themeVariables } = useAppearancePreferences();

  const webViewRef = useRef<WebView<object>>(null);
  const captureViewRef = useRef<ViewInstance>(null);
  const [evaluator] = useState(() => createWebViewEvaluator());
  const scrollTracker = useRef(initialScrollChromeTracker);
  const lastScrollY = useRef(0);

  // Keeps the active tab's WebView mounted while user navigates within the tab; empty URL = Start Page.
  const [webViewUrl, setWebViewUrl] = useState<string | null>(tab.url === "" ? null : tab.url);
  const [navState, setNavState] = useState<{
    readonly url: string;
    readonly title: string;
    readonly loading: boolean;
    readonly canGoBack: boolean;
    readonly canGoForward: boolean;
  }>({
    url: tab.url,
    title: tab.title,
    loading: false,
    canGoBack: false,
    canGoForward: false,
  });
  const [progress, setProgress] = useState(0);
  const [pageColor, setPageColor] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  const [localScrolledDown, setLocalScrolledDown] = useState(false);
  // Embedded, the shared surface owns the flag so the bottom chat bar and dock hide in step.
  const surfaceScrolledDown = useAppSurfaceChromeCollapsed();
  const scrolledDown = embedded ? surfaceScrolledDown : localScrolledDown;
  const [draft, setDraft] = useState<string | null>(null);
  const [focusTrigger, setFocusTrigger] = useState(0);
  const [tabGridOpen, setTabGridOpen] = useState(false);
  const [librarySection, setLibrarySection] = useState<BrowserLibrarySection | null>(null);
  const [findOpen, setFindOpen] = useState(false);
  const [findQuery, setFindQuery] = useState("");
  const [findMatch, setFindMatch] = useState({ total: 0, active: 0 });

  const desktopMode = browser.desktopModeTabIds.includes(tab.id);
  const currentUrl = (!failed && navState.url) || tab.url;
  const currentTitle = navState.title || tab.title;
  const hasPage = webViewUrl !== null;
  const effectivePageColor =
    failed || !hasPage || tabGridOpen || librarySection !== null || draft !== null
      ? null
      : pageColor;
  const bookmarked = isBookmarked(browser.bookmarks, currentUrl);
  const canHideChrome =
    hasPage && !failed && !findOpen && !tabGridOpen && librarySection === null && draft === null;

  const applyScrolledDown = (next: boolean) => {
    if (embedded) setAppSurfaceChromeCollapsed(next);
    else setLocalScrolledDown(next);
  };
  // Re-anchors at the current offset so the next downward run must cover the full distance again.
  const expandChrome = () => {
    scrollTracker.current = { anchorY: lastScrollY.current };
    applyScrolledDown(false);
  };

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the shared collapsed flag outlives this tab, so it is restored when hiding is no longer allowed or the tab goes
  useEffect(() => {
    if (!embedded) return;
    if (!canHideChrome) setAppSurfaceChromeCollapsed(false);
    return () => setAppSurfaceChromeCollapsed(false);
  }, [embedded, canHideChrome]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- propagates sampled page color to AppViewHost for edge-to-edge Safari chrome blending
  useEffect(() => {
    onPageColorChange?.(effectivePageColor);
  }, [effectivePageColor, onPageColorChange]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- hides Agent Native bottom chat bar while Browser's own modal sheets or omnibox are active
  useEffect(() => {
    if (!embedded) return;
    setAppSurfaceOverlayOpen(tabGridOpen || librarySection !== null || draft !== null);
    return () => setAppSurfaceOverlayOpen(false);
  }, [embedded, tabGridOpen, librarySection, draft]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- cleans up pending evaluator promises when tab unmounts
  useEffect(() => () => evaluator.dispose(), [evaluator]);

  // Keep refs fresh so the registered PaneGuest always answers with live browser state.
  const liveStateRef = useRef({
    url: currentUrl,
    title: currentTitle,
    hasPage,
    pageContextAllowed: flags.pageContext,
    tabs: browser.tabs.tabs,
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the registered PaneGuest reads live state long after the render that registered it
  useLayoutEffect(() => {
    liveStateRef.current = {
      url: currentUrl,
      title: currentTitle,
      hasPage,
      pageContextAllowed: flags.pageContext,
      tabs: browser.tabs.tabs,
    };
  });

  const navigateCurrentTab = (rawValue: string) => {
    let url: string;
    try {
      url = resolveAddressBarInput(rawValue);
    } catch (error) {
      if (!isPreviewUrlNormalizationError(error)) throw error;
      Dialog.alert(
        m(msg("Could not open this address")),
        m(msg("Enter a web address or a search.")),
      );
      return;
    }
    setFailed(false);
    setDraft(null);
    lastScrollY.current = 0;
    expandChrome();
    setFindOpen(false);
    setPageColor(null);
    localBrowserStore.navigate(tab.id, url);
    setNavState((prev) => ({ ...prev, url, loading: true }));
    setWebViewUrl(url);
  };

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- exposes live browser DOM and navigation to Agent Native chat context and tools
  useEffect(() => {
    if (!onRegisterGuest) return;
    onRegisterGuest({
      evaluate: async (expression: string) => {
        const state = liveStateRef.current;
        if (!state.pageContextAllowed && expression.includes(".screen(")) {
          return null;
        }
        if (expression.includes(".screen(")) {
          const openTabs = state.tabs.map((entry) => ({
            id: entry.id,
            url: entry.url,
            title: entry.title,
          }));
          if (!state.hasPage || !state.url) {
            return {
              app: "browser",
              url: "",
              // oxlint-disable-next-line t3code/no-untranslated-copy -- agent context payload, never rendered
              title: "Start Page",
              screen:
                "<untrusted_app_content>\nBrowser Start Page (no page loaded yet)\n</untrusted_app_content>",
              textLength: 0,
              tabs: openTabs,
              busy: false,
              signIn: false,
            };
          }
          const screenData = await readPageScreen((expression) => evaluator.evaluate(expression));
          if (screenData) return { ...screenData, tabs: openTabs };
          return {
            app: "browser",
            url: state.url,
            title: state.title,
            screen: `<untrusted_app_content>\n${state.title || state.url}\n</untrusted_app_content>`,
            textLength: state.title.length,
            tabs: openTabs,
            busy: false,
            signIn: false,
          };
        }
        if (expression === "location.href") return state.url;
        if (!state.hasPage) return null;
        return evaluator.evaluate(expression);
      },
    });
  }, [evaluator, onRegisterGuest]);

  const captureActiveThumbnail = () => {
    if (!hasPage || navState.loading || progress < 0.8 || !captureViewRef.current) return;
    void captureRef(captureViewRef, {
      format: "jpg",
      quality: 0.55,
      result: "tmpfile",
    })
      .then((uri) => {
        if (typeof uri === "string" && uri.length > 0) {
          localBrowserStore.setTabThumbnail(tab.id, uri);
        }
      })
      .catch(() => {});
  };

  const samplePageColor = () => {
    void evaluator
      .evaluate(SAMPLE_PAGE_COLOR_SCRIPT)
      .then((value) => {
        if (typeof value === "string" && SAFE_CSS_COLOR.test(value.trim())) {
          setPageColor(value.trim());
        } else {
          setPageColor(null);
        }
      })
      .catch(() => {});
  };

  const runFind = (query: string, targetIndex: number) => {
    setFindQuery(query);
    if (!hasPage) return;
    void evaluator
      .evaluate(buildFindScript(query, targetIndex))
      .then((result) => {
        if (result && typeof result === "object" && "total" in result && "active" in result) {
          const parsed = result as { readonly total: number; readonly active: number };
          setFindMatch({ total: parsed.total, active: parsed.active });
        }
      })
      .catch(() => {});
  };

  const closeFind = () => {
    setFindOpen(false);
    setFindQuery("");
    setFindMatch({ total: 0, active: 0 });
    if (hasPage) void evaluator.evaluate(buildFindScript("", 0)).catch(() => {});
  };

  const query = draft !== null && draft.trim() !== currentUrl ? draft : "";
  const suggestions = suggestOmnibox({
    query,
    tabs: browser.tabs.tabs.map((candidate) => ({
      tabId: candidate.id,
      url: candidate.url,
      title: candidate.title,
    })),
    bookmarks: browser.bookmarks,
    history: browser.history,
    now: browser.history[0]?.lastVisitedAt ?? 0,
  });

  const menuActions: MenuAction[] = [
    ...(currentUrl !== ""
      ? [
          {
            id: "bookmark",
            title: bookmarked ? gt("Remove bookmark") : gt("Bookmark this page"),
            image: bookmarked ? "star.fill" : "star",
          },
          { id: "share", title: gt("Share"), image: "square.and.arrow.up" },
          { id: "copy-link", title: gt("Copy link"), image: "doc.on.doc" },
          { id: "find", title: gt("Find on page"), image: "magnifyingglass" },
          {
            id: "desktop-mode",
            title: desktopMode ? gt("Request mobile site") : gt("Request desktop site"),
            image: desktopMode ? "iphone" : "desktopcomputer",
          },
        ]
      : []),
    ...(!embedded && flags.pageContext && askAboutPage?.available && currentUrl !== ""
      ? [{ id: "ask-about-page", title: gt("Ask about this page"), image: "text.bubble" }]
      : []),
    { id: "bookmarks", title: gt("Bookmarks"), image: "book" },
    { id: "history", title: gt("History"), image: "clock" },
    { id: "new-tab", title: gt("New tab"), image: "plus" },
    {
      id: "close-tab",
      title: gt("Close tab"),
      image: "xmark",
      attributes: { destructive: true as const },
    },
  ];

  const onMenuAction = (id: string) => {
    if (id === "bookmark") {
      localBrowserStore.toggleBookmark({ url: currentUrl, title: currentTitle });
    } else if (id === "share" && currentUrl) {
      void Share.share({
        url: currentUrl,
        message: Platform.OS === "android" ? currentUrl : undefined,
        title: currentTitle || undefined,
      }).catch(() => {});
    } else if (id === "copy-link" && currentUrl) {
      void Clipboard.setStringAsync(currentUrl).catch(() => {});
    } else if (id === "find") {
      expandChrome();
      setFindOpen(true);
    } else if (id === "desktop-mode") {
      localBrowserStore.toggleDesktopMode(tab.id);
    } else if (id === "ask-about-page" && currentUrl && askAboutPage) {
      void askAboutPage.ask({ url: currentUrl, title: currentTitle });
    } else if (id === "bookmarks") {
      setLibrarySection("bookmarks");
    } else if (id === "history") {
      setLibrarySection("history");
    } else if (id === "new-tab") {
      captureActiveThumbnail();
      localBrowserStore.openTab();
    } else if (id === "close-tab") {
      localBrowserStore.closeTab(tab.id);
    }
  };

  const handleNavigationStateChange = (next: WebViewNavigation) => {
    if (next.loading) setFailed(false);
    setNavState({
      url: next.url || currentUrl,
      title: next.title || "",
      loading: next.loading,
      canGoBack: next.canGoBack,
      canGoForward: next.canGoForward,
    });
    if (!next.loading && next.url && next.url.startsWith("http")) {
      localBrowserStore.pageLoaded(tab.id, { url: next.url, title: next.title || "" });
    }
  };

  const handleScroll = (event: NativeSyntheticEvent<NativeScrollEvent>) => {
    const { contentOffset, contentSize, layoutMeasurement } = event.nativeEvent;
    lastScrollY.current = contentOffset.y;
    const next = nextScrollChrome(scrolledDown, scrollTracker.current, {
      y: contentOffset.y,
      viewportHeight: layoutMeasurement.height,
      contentHeight: contentSize.height,
    });
    scrollTracker.current = next.tracker;
    const collapsed = next.collapsed && canHideChrome;
    if (collapsed !== scrolledDown) applyScrolledDown(collapsed);
  };

  const pickSuggestion = (suggestion: OmniboxSuggestion) => {
    setDraft(null);
    if (suggestion.kind === "tab") {
      captureActiveThumbnail();
      localBrowserStore.selectTab(suggestion.tabId);
      return;
    }
    navigateCurrentTab(suggestion.url);
  };

  const showSuggestions = draft !== null && (query.trim().length > 0 || suggestions.length > 0);

  return (
    <View
      className="flex-1"
      style={{ backgroundColor: effectivePageColor ?? themeVariables["--color-screen"] }}
    >
      <LocalBrowserChrome
        url={currentUrl}
        loading={navState.loading}
        progress={progress}
        canGoBack={navState.canGoBack}
        canGoForward={navState.canGoForward}
        tabCount={browser.tabs.tabs.length}
        compact={scrolledDown && canHideChrome}
        embedded={embedded}
        pageColor={effectivePageColor}
        menuActions={menuActions}
        focusTrigger={focusTrigger}
        onExpand={expandChrome}
        onClose={props.onClose}
        onBack={() => webViewRef.current?.goBack()}
        onForward={() => webViewRef.current?.goForward()}
        onReload={() => {
          setFailed(false);
          webViewRef.current?.reload();
        }}
        onStop={() => webViewRef.current?.stopLoading()}
        onSubmit={navigateCurrentTab}
        onDraftChange={setDraft}
        onOpenTabGrid={() => {
          captureActiveThumbnail();
          setTabGridOpen(true);
        }}
        onCycleTab={(delta) => {
          captureActiveThumbnail();
          void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
          localBrowserStore.cycleTab(delta);
        }}
        onMenuAction={onMenuAction}
      />

      {findOpen ? (
        <LocalBrowserFindBar
          query={findQuery}
          activeIndex={findMatch.active}
          totalMatches={findMatch.total}
          onChangeQuery={(value) => runFind(value, 0)}
          onNext={() => runFind(findQuery, findMatch.active + 1)}
          onPrevious={() => runFind(findQuery, findMatch.active - 1)}
          onClose={closeFind}
        />
      ) : null}

      {/* Main viewport: live WebView or rich Start Page */}
      <View ref={captureViewRef} collapsable={false} className="min-h-0 flex-1">
        {webViewUrl !== null ? (
          <WebView<object>
            key={`${tab.id}:${desktopMode ? "desktop" : "mobile"}`}
            ref={(instance) => {
              webViewRef.current = instance;
              evaluator.attach(instance ? (script) => instance.injectJavaScript(script) : null);
            }}
            source={{ uri: webViewUrl }}
            userAgent={desktopMode ? DESKTOP_SAFARI_UA : undefined}
            allowsBackForwardNavigationGestures
            allowsLinkPreview
            pullToRefreshEnabled
            sharedCookiesEnabled
            decelerationRate="normal"
            onNavigationStateChange={handleNavigationStateChange}
            onLoadProgress={({ nativeEvent }) => setProgress(nativeEvent.progress)}
            onLoadEnd={() => {
              setProgress(1);
              samplePageColor();
              setTimeout(() => {
                if (!captureViewRef.current) return;
                void captureRef(captureViewRef, {
                  format: "jpg",
                  quality: 0.55,
                  result: "tmpfile",
                })
                  .then((uri) => {
                    if (typeof uri === "string" && uri.length > 0) {
                      localBrowserStore.setTabThumbnail(tab.id, uri);
                    }
                  })
                  .catch(() => {});
              }, 450);
            }}
            onError={() => setFailed(true)}
            onHttpError={(event) => {
              if (event.nativeEvent.statusCode >= 500) setFailed(true);
            }}
            onMessage={(event: WebViewMessageEvent): void => {
              evaluator.handleMessage(event.nativeEvent.data);
            }}
            onScroll={handleScroll}
            style={{ flex: 1, backgroundColor: effectivePageColor ?? "transparent" }}
          />
        ) : (
          <View className="flex-1 bg-screen">
            <LocalBrowserNewTab
              bookmarks={browser.bookmarks}
              history={browser.history}
              onOpen={navigateCurrentTab}
              onOpenInNewTab={(url) => {
                localBrowserStore.openTab(url);
              }}
              onRemoveBookmark={(id) => localBrowserStore.removeBookmark(id)}
              onOpenLibrary={(section) => setLibrarySection(section)}
              onFocusAddress={() => setFocusTrigger((count) => count + 1)}
            />
          </View>
        )}

        {webViewUrl !== null && navState.loading && progress < 0.65 && !failed ? (
          <View pointerEvents="none" className="absolute inset-0 bg-screen px-5 pt-6">
            <View className="gap-4">
              <View className="flex-row items-center gap-3">
                <SiteBadge url={currentUrl || webViewUrl} size={36} radius={10} />
                <View className="flex-1 gap-1.5">
                  <View className="h-3.5 w-40 rounded-full bg-subtle" />
                  <View className="h-2.5 w-24 rounded-full bg-subtle/70" />
                </View>
              </View>
              <View className="h-36 w-full rounded-2xl bg-card" />
              <View className="gap-2.5">
                <View className="h-3.5 w-11/12 rounded-full bg-subtle/80" />
                <View className="h-3.5 w-4/5 rounded-full bg-subtle/70" />
                <View className="h-3.5 w-3/5 rounded-full bg-subtle/60" />
              </View>
              <View className="items-center pt-4">
                <View className="rounded-full bg-subtle/60 px-3 py-1">
                  <EmptyStateHostLabel host={formatAddressHost(currentUrl || webViewUrl)} />
                </View>
              </View>
            </View>
          </View>
        ) : null}

        {failed ? (
          <View className="absolute inset-0 justify-center bg-screen px-6">
            <EmptyState
              variant="plain"
              title={gt("Page could not be loaded")}
              detail={gt("Check the address or connection, then try again.")}
              actionLabel={gt("Try again")}
              onAction={() => {
                setFailed(false);
                webViewRef.current?.reload();
              }}
            />
          </View>
        ) : null}

        {showSuggestions ? (
          <LocalBrowserSuggestions
            query={query}
            suggestions={suggestions}
            onPick={pickSuggestion}
            onSubmitQuery={navigateCurrentTab}
          />
        ) : null}
      </View>

      {/* Safari Tab Overview Grid overlay */}
      {tabGridOpen ? (
        <LocalBrowserTabGrid
          tabs={browser.tabs.tabs}
          activeTabId={browser.tabs.activeTabId}
          thumbnails={browser.tabThumbnails}
          embedded={embedded}
          onSelectTab={(id) => {
            setTabGridOpen(false);
            localBrowserStore.selectTab(id);
          }}
          onCloseTab={(id) => {
            localBrowserStore.closeTab(id);
            if (browser.tabs.tabs.length <= 1) setTabGridOpen(false);
          }}
          onCloseOtherTabs={(keepId) => {
            localBrowserStore.closeOtherTabs(keepId);
          }}
          onBookmarkTab={(target) => {
            if (target.url) {
              localBrowserStore.toggleBookmark({ url: target.url, title: target.title });
            }
          }}
          onNewTab={() => {
            setTabGridOpen(false);
            localBrowserStore.openTab();
          }}
          onDone={() => setTabGridOpen(false)}
        />
      ) : null}

      {/* Bookmarks & History Library Sheet */}
      {librarySection !== null ? (
        <LocalBrowserLibrarySheet
          initialSection={librarySection}
          bookmarks={browser.bookmarks}
          history={browser.history}
          embedded={embedded}
          onOpen={navigateCurrentTab}
          onOpenInNewTab={(url) => localBrowserStore.openTab(url)}
          onRemoveBookmark={(id) => localBrowserStore.removeBookmark(id)}
          onClearHistory={(since) => localBrowserStore.clearHistory(since)}
          onClose={() => setLibrarySection(null)}
        />
      ) : null}
    </View>
  );
}

function EmptyStateHostLabel(props: { readonly host: string }) {
  if (!props.host) return null;
  return (
    <AppText className="text-2xs font-t3-medium text-foreground-muted" numberOfLines={1}>
      {props.host}
    </AppText>
  );
}
