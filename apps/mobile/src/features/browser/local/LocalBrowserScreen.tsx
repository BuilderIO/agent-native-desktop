import { useNavigation } from "@react-navigation/native";
import { EnvironmentId } from "@t3tools/contracts";
import { isBookmarked, suggestOmnibox } from "@t3tools/shared/browserLibrary";
import { isPreviewUrlNormalizationError, resolveAddressBarInput } from "@t3tools/shared/preview";
import type { MenuAction } from "@react-native-menu/menu";
import { msg, useGT } from "gt-react-native";
import { useEffect, useRef, useState } from "react";
import { View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";

import * as Dialog from "../../../components/ui/Dialog";
import { EmptyState } from "../../../components/ui/EmptyState";
import { Menu } from "../../../components/ui/Menu";
import { m } from "../../../i18n/messages";
import { useAppearancePreferences } from "../../settings/appearance/AppearancePreferencesProvider";
import { BrowserChrome, RoundButton, type Ink } from "../BrowserBar";
import { TunnelWebView, type TunnelNavigation, type TunnelWebViewRef } from "../TunnelWebView";
import { LocalBrowserNewTab } from "./LocalBrowserNewTab";
import { LocalBrowserSuggestions } from "./LocalBrowserSuggestions";
import { activeLocalBrowserTab } from "./localBrowserTabs";
import { localBrowserStore, useLocalBrowser } from "./localBrowser";
import { useAiBrowserFlags } from "./useAiBrowserFlags";
import { useAskAboutPage } from "./useAskAboutPage";

// The webview needs an environment to name; a page on the open web never reaches its tunnel.
const LOCAL_BROWSER_ENVIRONMENT = EnvironmentId.make("local-browser");

export function LocalBrowserRouteScreen() {
  const navigation = useNavigation();
  return <LocalBrowserScreen onClose={() => navigation.goBack()} />;
}

/** A browser on this phone: its own tabs, bookmarks and history, with the chat one tap away. */
export function LocalBrowserScreen(props: { readonly onClose: () => void }) {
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
  if (tab === null) return <View className="flex-1 bg-sheet-solid" />;
  return <LocalBrowserTab key={tab.id} tab={tab} onClose={props.onClose} />;
}

function LocalBrowserTab(props: {
  readonly tab: { readonly id: string; readonly url: string; readonly title: string };
  readonly onClose: () => void;
}) {
  const { tab } = props;
  const gt = useGT();
  const browser = useLocalBrowser();
  const flags = useAiBrowserFlags();
  const askAboutPage = useAskAboutPage();
  const { themeVariables } = useAppearancePreferences();
  const webView = useRef<TunnelWebViewRef>(null);
  // A tab remounts on switching, so the page it opens with is the one it last showed. The webview
  // takes its first address once and then navigates itself; a new tab has none until one is typed.
  const [webViewUrl, setWebViewUrl] = useState<string | null>(tab.url === "" ? null : tab.url);
  const [page, setPage] = useState<TunnelNavigation | null>(null);
  const [failed, setFailed] = useState(false);
  const [draft, setDraft] = useState<string | null>(null);
  const current = (!failed && page?.url) || tab.url;
  const title = page?.title || tab.title;
  const hasPage = webViewUrl !== null;
  const pageColor = failed || !hasPage ? null : page?.pageColor || null;
  const bookmarked = isBookmarked(browser.bookmarks, current);

  const open = (value: string) => {
    let url: string;
    try {
      url = resolveAddressBarInput(value);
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
    localBrowserStore.navigate(tab.id, url);
    if (webViewUrl === null) setWebViewUrl(url);
    else void webView.current?.loadUrl(url);
  };
  const query = draft !== null && draft.trim() !== current ? draft : "";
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
    { id: "new", title: gt("New tab"), image: "plus" },
    ...(current !== ""
      ? [
          {
            id: "bookmark",
            title: bookmarked ? gt("Remove bookmark") : gt("Bookmark this page"),
            image: bookmarked ? "star.slash" : "star",
          },
        ]
      : []),
    ...browser.tabs.tabs.map((candidate) => ({
      id: `tab:${candidate.id}`,
      title: candidate.title.trim() || candidate.url || gt("New tab"),
      state: candidate.id === tab.id ? ("on" as const) : ("off" as const),
    })),
    {
      id: "close",
      title: gt("Close tab"),
      image: "xmark",
      attributes: { destructive: true },
    },
  ];
  const onMenuAction = (id: string) => {
    if (id === "new") return void localBrowserStore.openTab();
    if (id === "close") return localBrowserStore.closeTab(tab.id);
    if (id === "bookmark") return localBrowserStore.toggleBookmark({ url: current, title });
    if (id.startsWith("tab:")) localBrowserStore.selectTab(id.slice("tab:".length));
  };

  return (
    <SafeAreaView
      edges={["left", "right"]}
      style={{ flex: 1, backgroundColor: pageColor ?? themeVariables["--color-sheet-solid"] }}
    >
      <BrowserChrome
        scrollsUnderBar
        holdExpanded={failed || !hasPage}
        bar={{
          url: current,
          editable: true,
          canGoBack: page?.canGoBack ?? false,
          onClose: props.onClose,
          onBack: () => void webView.current?.goBack(),
          onReload: () => {
            setFailed(false);
            void webView.current?.reload();
          },
          onSubmit: open,
          onDraftChange: setDraft,
          pageColor,
          trailing: trailingControls({
            askAboutPage:
              flags.pageContext && askAboutPage.available && current !== ""
                ? () => void askAboutPage.ask({ url: current, title })
                : null,
            menuActions,
            onMenuAction,
            tabCount: browser.tabs.tabs.length,
          }),
        }}
      >
        {({ topInset, onScrollDirection }) => (
          <>
            {webViewUrl !== null ? (
              <TunnelWebView
                key={tab.id}
                ref={webView}
                className="flex-1"
                environmentId={LOCAL_BROWSER_ENVIRONMENT}
                url={webViewUrl}
                topInset={topInset}
                onNavigationChange={(next) => {
                  if (next.loading) setFailed(false);
                  setPage(next);
                  // A page counts once it has finished loading, so history keeps its own title.
                  if (!next.loading && next.url !== "") {
                    localBrowserStore.pageLoaded(tab.id, { url: next.url, title: next.title });
                  }
                }}
                onScrollDirection={onScrollDirection}
                onLoadError={(failure) => {
                  if (failure.url) localBrowserStore.navigate(tab.id, failure.url);
                  setFailed(true);
                }}
              />
            ) : (
              <View className="flex-1 bg-sheet-solid">
                <LocalBrowserNewTab
                  topInset={topInset}
                  bookmarks={browser.bookmarks}
                  history={browser.history}
                  onOpen={open}
                />
              </View>
            )}
            {failed ? (
              // Opaque, so the webview's own error page never shows through the sheet color.
              <View
                className="absolute inset-0 items-center justify-center"
                style={{
                  backgroundColor: themeVariables["--color-sheet-solid"],
                  paddingTop: topInset,
                }}
              >
                <View className="w-full max-w-md">
                  <EmptyState
                    variant="plain"
                    title={gt("Can't open {host}", { host: hostOf(current) })}
                    detail={gt("Check the address and your connection, then try again.")}
                    actionLabel={gt("Try again")}
                    onAction={() => {
                      setFailed(false);
                      void webView.current?.reload();
                    }}
                  />
                </View>
              </View>
            ) : null}
            {suggestions.length > 0 ? (
              <LocalBrowserSuggestions
                topInset={topInset}
                suggestions={suggestions}
                onPick={(suggestion) => {
                  if (suggestion.kind === "tab") {
                    setDraft(null);
                    localBrowserStore.selectTab(suggestion.tabId);
                  } else {
                    open(suggestion.url);
                  }
                }}
              />
            ) : null}
          </>
        )}
      </BrowserChrome>
    </SafeAreaView>
  );
}

/** Ask about the page and the tabs menu, drawn in the bar's ink color. */
function trailingControls(options: {
  readonly askAboutPage: (() => void) | null;
  readonly menuActions: MenuAction[];
  readonly onMenuAction: (id: string) => void;
  readonly tabCount: number;
}) {
  return (ink: Ink) => <BarControls ink={ink} {...options} />;
}

function BarControls(props: {
  readonly ink: Ink;
  readonly askAboutPage: (() => void) | null;
  readonly menuActions: MenuAction[];
  readonly onMenuAction: (id: string) => void;
  readonly tabCount: number;
}) {
  const gt = useGT();
  return (
    <>
      {props.askAboutPage === null ? null : (
        <RoundButton
          icon="text.bubble"
          label={gt("Ask about this page")}
          ink={props.ink}
          onPress={props.askAboutPage}
        />
      )}
      <Menu
        accessible
        accessibilityLabel={gt("Tabs")}
        accessibilityRole="button"
        actions={props.menuActions}
        onPressAction={({ nativeEvent }) => props.onMenuAction(nativeEvent.event)}
      >
        <RoundButton
          icon="square.on.square"
          label={gt("Tabs")}
          ink={props.ink}
          badge={String(props.tabCount)}
          onPress={() => {}}
        />
      </Menu>
    </>
  );
}

function hostOf(value: string): string {
  try {
    return new URL(value).host;
  } catch {
    return value;
  }
}
