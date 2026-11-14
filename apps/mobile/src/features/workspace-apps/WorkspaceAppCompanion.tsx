import { useIsFocused } from "@react-navigation/native";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { useEffect, useRef, useState } from "react";
import { Pressable, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { WebView } from "react-native-webview";

import { AppText as Text } from "../../components/ui/AppText";
import { SymbolView } from "../../components/ui/AppSymbol";
import Animated from "react-native-reanimated";

import { AppGlyph } from "./AppGlyph";
import { PagerChatOverlay, PagerEdgeStrips, useAppPageStyle, usePagerSync } from "./appPager";
import { useAppForeground } from "../../lib/appState";
import { useSelectWorkspaceTab } from "../workspace/useSelectWorkspaceTab";
import {
  companionKey,
  setCompanionMode,
  showCompanion,
  takePendingApp,
  useCompanion,
  type Companion,
} from "./companionStore";
import { useNativeBridge } from "../native-bridge/useNativeBridge";
import { isGoogleAuthStart, isGoogleConsent, signInWithGoogle } from "./googleSignIn";
import { isSessionPromoteUrl, sessionPromoteUrl } from "./oauthCallback";
import { findCatalogApp, phoneApps } from "./mobileApps";
import { createThreadPaneHost, registerGuest, reportLoaded } from "./paneRegistry";
import { acquireWorkspaceAppHost, registerThreadPaneHost } from "./workspaceAppHost";
import { createWebViewEvaluator } from "./webViewEvaluator";

const LOAD_FAILED = "The app could not load. Check the connection and try again.";
const OTHER_SITE = "That link opens another site, which this panel does not open.";
const GOOGLE_NOT_FINISHED = "Google sign-in did not finish. Tap Back and try again.";
// The header toolbar swallows touches below its visible bounds, so controls sit this far under it.
const HEADER_CLEARANCE = 56;
// The chat shows its own controls at the top; the pill takes the row under them.
const PILL_ROW_OFFSET = 52;
const HEADER_HEIGHT = 44;

/**
 * The phone's version of the desktop's app pane: the thread's app fills the screen under a normal
 * header and above the bottom row, like any full-screen app. The agent opens it by asking the
 * server for the app; the person can switch to the chat, which keeps the page alive, hidden.
 */
export function WorkspaceAppCompanion(props: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly top: number;
  /** Height the composer takes at the bottom; the app stops above it. */
  readonly bottomReserve: number;
  /** The agent's newest reply, shown as a bubble over the app. */
  readonly latestReply: string | null;
}) {
  const { environmentId, threadId, top } = props;
  const key = companionKey(environmentId, threadId);
  const companion = useCompanion(key);
  const focused = useIsFocused();
  const foreground = useAppForeground();

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- registers this visible thread as the target of pane requests for it
  useEffect(() => registerThreadPaneHost(key, createThreadPaneHost(key)), [key]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- shows the app picked on the home screen in the chat it opened
  useEffect(() => {
    const picked = takePendingApp();
    if (picked) showCompanion(key, { ...picked, url: picked.baseUrl });
  }, [key]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- joins the server's pane-host list only while a thread is showing in the foreground
  useEffect(
    () => (focused && foreground ? acquireWorkspaceAppHost(environmentId) : undefined),
    [environmentId, focused, foreground],
  );

  if (!focused) return null;
  if (!companion) return <AppPicker companionKey={key} top={top + HEADER_CLEARANCE} />;
  return (
    <CompanionPanel
      companionKey={key}
      companion={companion}
      bottomReserve={props.bottomReserve}
      latestReply={props.latestReply}
    />
  );
}

function CompanionPanel(props: {
  readonly companionKey: string;
  readonly companion: Companion;
  readonly bottomReserve: number;
  readonly latestReply: string | null;
}) {
  const { companionKey: key, companion } = props;
  const insets = useSafeAreaInsets();
  const selectTab = useSelectWorkspaceTab();
  const [evaluator] = useState(() => createWebViewEvaluator());
  const nativeBridge = useNativeBridge(companion.baseUrl, companion.loadId, evaluator);
  const [notice, setNotice] = useState<string | null>(null);
  const googleInFlight = useRef(false);
  const [loadedId, setLoadedId] = useState(0);
  const [replyOpen, setReplyOpen] = useState(false);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- exposes this mounted page to the pane host and rejects pending reads when it unmounts
  useEffect(() => {
    const unregister = registerGuest(key, { evaluate: evaluator.evaluate });
    return () => {
      unregister();
      evaluator.dispose();
    };
  }, [key, evaluator]);

  const startGoogleSignIn = (startUrl: string) => {
    if (googleInFlight.current) return;
    googleInFlight.current = true;
    setNotice(null);
    signInWithGoogle(startUrl)
      .then((token) => {
        if (token === null) setNotice(GOOGLE_NOT_FINISHED);
        else
          showCompanion(
            key,
            { ...companion, url: sessionPromoteUrl(companion.baseUrl, token) },
            { reload: true },
          );
      })
      .catch(() => setNotice(GOOGLE_NOT_FINISHED))
      .finally(() => {
        googleInFlight.current = false;
      });
  };

  const chatShowing = companion.mode === "chat";
  usePagerSync(key, chatShowing);
  const pageStyle = useAppPageStyle(key);
  const origin = new URL(companion.baseUrl).origin;
  return (
    <>
      {chatShowing ? (
        <PagerChatOverlay companionKey={key}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={`Show ${companion.name}`}
            onPress={() => setCompanionMode(key, "app")}
            className="absolute left-4 z-20 h-9 flex-row items-center gap-2 rounded-full border border-border bg-sheet px-3.5"
            style={{ top: insets.top + PILL_ROW_OFFSET }}
          >
            <AppGlyph icon={findIcon(companion.baseUrl)} size={14} />
            <Text className="text-xs font-t3-bold text-foreground">Showing {companion.name}</Text>
            <SymbolView
              name="chevron.down"
              size={12}
              tintColorClassName="accent-icon"
              type="monochrome"
            />
          </Pressable>
        </PagerChatOverlay>
      ) : null}
      <Animated.View
        pointerEvents={chatShowing ? "none" : "auto"}
        className="absolute inset-x-0 top-0 z-10 bg-sheet-solid"
        style={[{ bottom: props.bottomReserve }, pageStyle]}
      >
        <View
          className="border-b border-border"
          style={{ paddingTop: insets.top, height: insets.top + HEADER_HEIGHT }}
        >
          <View className="h-11 flex-row items-center gap-1 px-2">
            <HeaderButton
              label="Back to apps"
              symbol="chevron.left"
              onPress={() => selectTab("apps")}
            />
            <AppGlyph icon={findIcon(companion.baseUrl)} size={18} />
            <Text className="flex-1 text-base font-t3-bold text-foreground" numberOfLines={1}>
              {companion.name}
            </Text>
            <HeaderButton
              label="Reload"
              symbol="arrow.clockwise"
              onPress={() => showCompanion(key, companion, { reload: true })}
            />
            <HeaderButton
              label="Chat"
              symbol="bubble.left"
              onPress={() => setCompanionMode(key, "chat")}
            />
          </View>
        </View>
        <View className="flex-1">
          <WebView<object>
            key={companion.loadId}
            {...nativeBridge}
            source={{ uri: companion.url }}
            onLoadEnd={() => {
              // The session endpoint has set the cookie: forget the token and open the app itself.
              if (isSessionPromoteUrl(companion.url)) {
                showCompanion(key, { ...companion, url: companion.baseUrl }, { reload: true });
                return;
              }
              setLoadedId(companion.loadId);
              reportLoaded(key, companion.loadId);
            }}
            // WKWebView blanks a page whose process was killed or whose load failed; load it again.
            onContentProcessDidTerminate={() => showCompanion(key, companion, { reload: true })}
            onError={() => setNotice(LOAD_FAILED)}
            onHttpError={() => setNotice(LOAD_FAILED)}
            onShouldStartLoadWithRequest={(request) => {
              // Google refuses sign-in inside an embedded page: run it in the system browser instead.
              if (isGoogleAuthStart(request.url, origin) || isGoogleConsent(request.url)) {
                startGoogleSignIn(request.url);
                return false;
              }
              if (request.url === "about:blank" || request.url.startsWith(origin)) return true;
              setNotice(OTHER_SITE);
              return false;
            }}
            originWhitelist={["https://*", "http://*"]}
            setSupportMultipleWindows={false}
            sharedCookiesEnabled
            style={{ flex: 1, backgroundColor: "transparent" }}
          />
          {props.latestReply !== null && notice === null ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Latest reply"
              onPress={() => setReplyOpen((value) => !value)}
              className="absolute inset-x-3 bottom-3 rounded-2xl border border-border bg-sheet px-3.5 py-2.5"
            >
              <Text className="text-sm text-foreground" numberOfLines={replyOpen ? 12 : 3}>
                {props.latestReply}
              </Text>
            </Pressable>
          ) : null}
          {loadedId !== companion.loadId && notice === null ? (
            <View
              pointerEvents="none"
              className="absolute inset-0 items-center justify-center bg-sheet-solid"
            >
              <Text className="text-xs text-foreground-muted">Loading {companion.name}…</Text>
            </View>
          ) : null}
          {notice !== null ? (
            <View className="absolute inset-x-0 bottom-0 gap-2 border-t border-border bg-sheet-solid p-3">
              <Text className="text-xs text-foreground">{notice}</Text>
              <Pressable
                accessibilityRole="button"
                onPress={() => {
                  setNotice(null);
                  showCompanion(key, companion, { reload: true });
                }}
                className="h-9 items-center justify-center self-start rounded-full bg-subtle px-4"
              >
                <Text className="text-xs font-t3-bold text-foreground">
                  Back to {companion.name}
                </Text>
              </Pressable>
            </View>
          ) : null}
        </View>
        <PagerEdgeStrips
          companionKey={key}
          top={insets.top + HEADER_HEIGHT}
          onBack={() => selectTab("apps")}
        />
      </Animated.View>
    </>
  );
}

const findIcon = (baseUrl: string) => findCatalogApp(baseUrl)?.icon;

function HeaderButton(props: {
  readonly label: string;
  readonly symbol: "arrow.clockwise" | "bubble.left" | "chevron.left";
  readonly onPress: () => void;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={props.label}
      hitSlop={6}
      onPress={props.onPress}
      className="size-10 items-center justify-center rounded-full"
    >
      <SymbolView
        name={props.symbol}
        size={14}
        tintColorClassName="accent-icon"
        type="monochrome"
      />
    </Pressable>
  );
}

function AppPicker(props: { readonly companionKey: string; readonly top: number }) {
  const [open, setOpen] = useState(false);
  return (
    <View
      pointerEvents="box-none"
      className="absolute right-3 z-20 items-end"
      style={{ top: props.top }}
    >
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="Apps"
        onPress={() => setOpen((value) => !value)}
        className="size-11 items-center justify-center rounded-full bg-subtle"
      >
        <SymbolView
          name="square.grid.2x2"
          size={18}
          tintColorClassName="accent-icon"
          type="monochrome"
        />
      </Pressable>
      {open ? (
        <View className="mt-2 min-w-36 overflow-hidden rounded-2xl border border-border bg-sheet shadow-md shadow-black/20">
          {phoneApps.map((app) => (
            <Pressable
              key={app.app}
              accessibilityRole="button"
              accessibilityLabel={`Show ${app.name}`}
              onPress={() => {
                setOpen(false);
                showCompanion(props.companionKey, { ...app, url: app.baseUrl });
              }}
              className="h-11 justify-center px-4"
            >
              <Text className="text-sm font-t3-bold text-foreground">{app.name}</Text>
            </Pressable>
          ))}
        </View>
      ) : null}
    </View>
  );
}
