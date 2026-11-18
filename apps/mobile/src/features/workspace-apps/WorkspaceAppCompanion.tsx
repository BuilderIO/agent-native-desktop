import { useIsFocused } from "@react-navigation/native";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { Pressable, useWindowDimensions, View, type ViewInstance } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { AppText as Text } from "../../components/ui/AppText";
import { SymbolView } from "../../components/ui/AppSymbol";
import Animated from "react-native-reanimated";

import { useCompanionSplit } from "./CompanionWorkspace";
import { AppGlyph } from "./AppGlyph";
import { PagerChatOverlay, useAppPageStyle, usePagerSync } from "./appPager";
import {
  getAppViewControls,
  publishAppSurface,
  setSurfaceFrame,
  withdrawAppSurface,
} from "./appViewSurface";
import { useAppForeground } from "../../lib/appState";
import { useSelectWorkspaceTab } from "../layout/workspace/useSelectWorkspaceTab";
import {
  companionKey,
  setCompanionMode,
  showCompanion,
  takePendingApp,
  useCompanion,
  type Companion,
} from "./companionStore";
import { launchStartedAt, logLaunch } from "./launchTimings";
import { findCatalogApp, phoneApps } from "./mobileApps";
import { createThreadPaneHost, registerGuest, reportLoaded } from "./paneRegistry";
import { acquireWorkspaceAppHost, registerThreadPaneHost } from "./workspaceAppHost";
import { isLoaded } from "./warmPool";
import { appViewPool, workspaceAppSnapshots } from "./warmRuntime";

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
  const { baseUrl } = companion;
  const insets = useSafeAreaInsets();
  const window = useWindowDimensions();
  const split = useCompanionSplit();
  const windowHeight = window.height;
  const selectTab = useSelectWorkspaceTab();
  const bodyRef = useRef<ViewInstance>(null);

  const leave = (action: () => void) => {
    const controls = getAppViewControls(baseUrl);
    if (controls) controls.leave(action);
    else action();
  };
  const onBackRef = useRef(() => {});
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps the back action the published surface calls current
  useLayoutEffect(() => {
    onBackRef.current = () => leave(() => selectTab("apps"));
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- registers this thread's app with the pane host; the live page itself belongs to the app view host
  useLayoutEffect(
    () =>
      registerGuest(key, {
        evaluate: (expression) =>
          getAppViewControls(baseUrl)?.guest.evaluate(expression) ??
          Promise.reject(new Error("The app page is not mounted.")),
      }),
    [key, baseUrl],
  );
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- asks the app view host for this thread's app page: an already hosted page is reused as it is, and the pane host hears when it is loaded
  useLayoutEffect(() => {
    const ask = () =>
      appViewPool.open(baseUrl, {
        url: companion.url,
        reload: companion.reload,
        requestId: companion.loadId,
      });
    let hostLoadId = ask();
    workspaceAppSnapshots.touch(baseUrl);
    const report = () => {
      const app = appViewPool.getState().apps.find((candidate) => candidate.baseUrl === baseUrl);
      // A new sign-in clears every page, this one included: bring it back.
      if (app === undefined) hostLoadId = ask();
      else if (app.loadedId >= hostLoadId) reportLoaded(key, companion.loadId);
    };
    report();
    return appViewPool.subscribe(report);
  }, [key, baseUrl, companion.url, companion.reload, companion.loadId]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- logs the launch in development
  useEffect(() => {
    if (launchStartedAt(baseUrl) === null) return;
    const app = appViewPool.getState().apps.find((candidate) => candidate.baseUrl === baseUrl);
    logLaunch(baseUrl, "panel", { loaded: app !== undefined && isLoaded(app) });
  }, [baseUrl]);

  const splitShowing = split !== null;
  const chatShowing = !split && companion.mode === "chat";
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- tells the app view host which app to put on screen, and takes it away when this panel goes
  useLayoutEffect(() => {
    publishAppSurface({
      key,
      baseUrl,
      name: companion.name,
      interactive: !chatShowing,
      split: splitShowing,
      latestReply: props.latestReply,
      onBack: () => onBackRef.current(),
    });
    return () => withdrawAppSurface(key);
  }, [key, baseUrl, companion.name, chatShowing, props.latestReply, splitShowing]);
  usePagerSync(key, chatShowing);
  const pageStyle = useAppPageStyle(key);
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
            <AppGlyph icon={findIcon(baseUrl)} size={14} />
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
      <View
        pointerEvents={chatShowing ? "none" : "auto"}
        className="absolute top-0 z-10"
        style={{
          bottom: Math.max(insets.bottom, props.bottomReserve),
          left: split?.appLeft ?? 0,
          right: split ? undefined : 0,
          width: split?.appWidth,
        }}
      >
        <View
          ref={bodyRef}
          pointerEvents="none"
          style={{
            position: "absolute",
            top: insets.top + HEADER_HEIGHT,
            bottom: 0,
            left: 0,
            right: 0,
          }}
          onLayout={() => measureBody(bodyRef, windowHeight, window.width)}
        />
        <Animated.View className="flex-1 bg-sheet-solid" style={pageStyle}>
          <View
            className="border-b border-border"
            style={{ paddingTop: insets.top, height: insets.top + HEADER_HEIGHT }}
          >
            <View className="h-11 flex-row items-center gap-1 px-2">
              <HeaderButton
                label="Back to apps"
                symbol="chevron.left"
                onPress={() => onBackRef.current()}
              />
              <AppGlyph icon={findIcon(baseUrl)} size={18} />
              <Text className="flex-1 text-base font-t3-bold text-foreground" numberOfLines={1}>
                {companion.name}
              </Text>
              <HeaderButton
                label="Reload"
                symbol="arrow.clockwise"
                onPress={() => showCompanion(key, companion, { reload: true })}
              />
              {split ? null : (
                <HeaderButton
                  label="Chat"
                  symbol="bubble.left"
                  onPress={() => leave(() => setCompanionMode(key, "chat"))}
                />
              )}
            </View>
          </View>
          <View className="flex-1" />
        </Animated.View>
      </View>
    </>
  );
}

const measureBody = (
  body: RefObject<ViewInstance | null>,
  windowHeight: number,
  windowWidth: number,
) =>
  body.current?.measureInWindow((x, y, width, h) => {
    if (h > 0 && width > 0 && x >= 0 && x < windowWidth && y < windowHeight)
      setSurfaceFrame({
        top: y,
        bottom: Math.max(0, windowHeight - y - h),
        left: x,
        right: Math.max(0, windowWidth - x - width),
      });
  });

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
