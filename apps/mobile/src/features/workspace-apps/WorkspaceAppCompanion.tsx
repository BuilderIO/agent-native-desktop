import { useIsFocused } from "@react-navigation/native";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { useEffect, useRef, useState } from "react";
import { Pressable, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { WebView } from "react-native-webview";

import { AppText as Text } from "../../components/ui/AppText";
import { SymbolView } from "../../components/ui/AppSymbol";
import { cn } from "../../lib/cn";
import { AppGlyph } from "./AppGlyph";
import { useAppForeground } from "../../lib/appState";
import {
  closeCompanion,
  companionKey,
  setCompanionMode,
  showCompanion,
  takePendingApp,
  useCompanion,
  type Companion,
} from "./companionStore";
import { WORKSPACE_APP_GUEST_SCRIPT } from "./guestScript";
import { isGoogleAuthStart, isGoogleConsent, signInWithGoogle } from "./googleSignIn";
import { isSessionPromoteUrl, sessionPromoteUrl } from "./oauthCallback";
import { findCatalogApp, phoneApps } from "./mobileApps";
import { createThreadPaneHost, registerGuest, reportLoaded } from "./paneRegistry";
import { acquireWorkspaceAppHost, registerThreadPaneHost } from "./workspaceAppHost";
import { createWebViewEvaluator } from "./webViewEvaluator";

const BOTTOM_GAP = 6;
const LOAD_FAILED = "The app could not load. Check the connection and try again.";
const OTHER_SITE = "That link opens another site, which this panel does not open.";
const GOOGLE_NOT_FINISHED = "Google sign-in did not finish. Tap Back and try again.";
// The header toolbar swallows touches below its visible bounds, so controls sit this far under it.
const HEADER_CLEARANCE = 56;
// The app starts just under the slim top bar; its controls live in that bar.
const PEEK_GAP = 6;
const PARTIAL_FRACTION = 0.55;

/**
 * The phone's version of the desktop's app pane: the thread's app docked under the header so the
 * answer and the composer stay on screen. The agent opens it by asking the server for the app;
 * the person can also open it from the Apps button, collapse it to a bar, or take it full screen.
 */
export function WorkspaceAppCompanion(props: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly top: number;
  /** Height the composer takes at the bottom; the app stops above it. */
  readonly bottomReserve: number;
  /** While typing, the app tucks into its bar so the composer and the thread stay visible. */
  readonly keyboardVisible: boolean;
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
      top={top}
      bottomReserve={props.bottomReserve}
      keyboardVisible={props.keyboardVisible}
      latestReply={props.latestReply}
    />
  );
}

function CompanionPanel(props: {
  readonly companionKey: string;
  readonly companion: Companion;
  readonly top: number;
  readonly bottomReserve: number;
  readonly keyboardVisible: boolean;
  readonly latestReply: string | null;
}) {
  const { companionKey: key, companion } = props;
  const insets = useSafeAreaInsets();
  const [evaluator] = useState(() => createWebViewEvaluator());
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

  // The app fills the screen above the composer: under the slim top bar, or, expanded, from the
  // status bar down with the top bar hidden.
  const expanded = companion.mode === "full";
  const bar = companion.mode === "bar" || props.keyboardVisible;
  const top = expanded && !bar ? insets.top : props.top + PEEK_GAP;
  // Partial leaves the chat visible below the app.
  const height = expanded ? "100%" : `${Math.round(PARTIAL_FRACTION * 100)}%`;
  const origin = new URL(companion.baseUrl).origin;
  return (
    <View
      pointerEvents="box-none"
      className="absolute inset-x-0 z-20"
      style={{ top, bottom: props.bottomReserve + BOTTOM_GAP }}
    >
      {bar ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`Show ${companion.name}`}
          onPress={() => setCompanionMode(key, "full")}
          className="mx-3 h-9 flex-row items-center gap-2 self-start rounded-full border border-border bg-sheet px-3.5"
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
      ) : null}
      <View
        pointerEvents={bar ? "none" : "auto"}
        className={cn(
          "overflow-hidden rounded-t-[22px] border border-b-0 border-border bg-sheet-solid shadow-lg shadow-black/20",
          bar && "absolute inset-x-0 top-0 opacity-0",
        )}
        style={{ height }}
      >
        {expanded ? (
          <View className="h-11 flex-row items-center gap-2 border-b border-border px-2">
            <HeaderButton
              label="Back to chat"
              symbol="chevron.left"
              onPress={() => setCompanionMode(key, "bar")}
            />
            <AppGlyph icon={findIcon(companion.baseUrl)} size={18} />
            <Text className="flex-1 text-sm font-t3-bold text-foreground" numberOfLines={1}>
              {companion.name}
            </Text>
            <HeaderButton
              label="Reload"
              symbol="arrow.clockwise"
              onPress={() => showCompanion(key, companion, { reload: true })}
            />
            <HeaderButton
              label="Shrink"
              symbol="arrow.down.right.and.arrow.up.left"
              onPress={() => setCompanionMode(key, "peek")}
            />
            <HeaderButton label="Close" symbol="xmark" onPress={() => closeCompanion(key)} />
          </View>
        ) : (
          <View className="h-9 flex-row items-center px-2">
            <View className="size-8" />
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={`Collapse ${companion.name}`}
              onPress={() => setCompanionMode(key, "bar")}
              className="h-9 flex-1 items-center justify-center"
            >
              <View className="h-1 w-9 rounded-full bg-border" />
            </Pressable>
            <HeaderButton
              label="Expand"
              symbol="arrow.up.left.and.arrow.down.right"
              onPress={() => setCompanionMode(key, "full")}
            />
          </View>
        )}
        <WebView<object>
          key={companion.loadId}
          ref={(node) => evaluator.attach(node ? (script) => node.injectJavaScript(script) : null)}
          source={{ uri: companion.url }}
          injectedJavaScriptBeforeContentLoaded={WORKSPACE_APP_GUEST_SCRIPT}
          onMessage={(event) => void evaluator.handleMessage(event.nativeEvent.data)}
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
            className="absolute inset-x-3 bottom-3 rounded-2xl border border-border bg-sheet px-3.5 py-2.5 shadow-md shadow-black/20"
          >
            <Text className="text-sm text-foreground" numberOfLines={replyOpen ? 12 : 3}>
              {props.latestReply}
            </Text>
          </Pressable>
        ) : null}
        {loadedId !== companion.loadId && notice === null ? (
          <View
            pointerEvents="none"
            className="absolute inset-x-0 bottom-0 top-11 items-center justify-center bg-sheet-solid"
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
              <Text className="text-xs font-t3-bold text-foreground">Back to {companion.name}</Text>
            </Pressable>
          </View>
        ) : null}
      </View>
    </View>
  );
}

const findIcon = (baseUrl: string) => findCatalogApp(baseUrl)?.icon;

function HeaderButton(props: {
  readonly label: string;
  readonly symbol:
    | "arrow.clockwise"
    | "arrow.up.left.and.arrow.down.right"
    | "arrow.down.right.and.arrow.up.left"
    | "chevron.left"
    | "chevron.up"
    | "xmark";
  readonly onPress: () => void;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={props.label}
      hitSlop={6}
      onPress={props.onPress}
      className="size-8 items-center justify-center rounded-full"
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
