import { useIsFocused } from "@react-navigation/native";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { Pressable, useWindowDimensions, View, type ViewInstance } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { AppText as Text } from "../../components/ui/AppText";
import { SymbolView } from "../../components/ui/AppSymbol";
import { GlassSurface } from "../../components/ui/GlassSurface";
import Animated from "react-native-reanimated";

import { useCompanionHost, useCompanionSplit } from "./CompanionWorkspace";
import { AppGlyph } from "./AppGlyph";
import { PagerChatOverlay, useAppPageStyle, usePagerSync } from "./appPager";
import {
  getAppViewControls,
  publishAppSurface,
  setSurfaceFrame,
  useAppBackgroundColor,
  useAppSurfaceChromeCollapsed,
  useAppSurfaceOverlayOpen,
  withdrawAppSurface,
} from "./appViewSurface";
import { useAppForeground } from "../../lib/appState";
import { deriveContentSideInsets } from "../../lib/reserved-regions";
import { useDeviceType, useNativeLayoutMetrics } from "../../native/native-layout-metrics";
import { deriveDuoCornerWidth } from "./duoCornerInset";
import { useSelectWorkspaceTab } from "../layout/workspace/useSelectWorkspaceTab";
import { usesPhoneChatShell } from "../agent-native-chat/chatBackend";
import {
  companionKey,
  setCompanionMode,
  showCompanion,
  takePendingApp,
  useCompanion,
  type Companion,
} from "./companionStore";
import { useAiBrowserFlags } from "../browser/local/useAiBrowserFlags";
import { launcherEnabled } from "./launcherEnabled";
import { launchStartedAt, logLaunch } from "./launchTimings";
import {
  findCatalogApp,
  isLocalBrowserAppUrl,
  useReadyApps,
  visibleLauncherApps,
} from "./mobileApps";
import { openAppsStore } from "./pinnedAppsStore";
import { createThreadPaneHost, registerGuest, reportLoaded } from "./paneRegistry";
import { acquireWorkspaceAppHost, registerThreadPaneHost } from "./workspaceAppHost";
import { isLoaded } from "./warmPool";
import { appViewPool, workspaceAppSnapshots } from "./warmRuntime";
import { T, useGT, Var } from "gt-react-native";

// The header toolbar swallows touches below its visible bounds, so controls sit this far under it.
const HEADER_CLEARANCE = 56;

/**
 * The phone's version of the desktop's app pane: the thread's app fills the screen from the top
 * safe area down to the chat bar (or to the bottom, beside the chat), with no shell header; its
 * back, reload and chat controls live in the chat bar. The agent opens it by asking the
 * server for the app; the person can switch to the chat, which keeps the page alive, hidden.
 */
export function WorkspaceAppCompanion(props: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly top: number;
  readonly hidePicker?: boolean;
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
  if (!companion) {
    return props.hidePicker ? null : <AppPicker companionKey={key} top={top + HEADER_CLEARANCE} />;
  }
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
  const gt = useGT();
  const insets = useSafeAreaInsets();
  const nativeMetrics = useNativeLayoutMetrics();
  const deviceType = useDeviceType();
  const sideInsets = deriveContentSideInsets(nativeMetrics);
  const window = useWindowDimensions();
  const split = useCompanionSplit();
  const host = useCompanionHost();
  const splitShowing = split !== null;
  const duoCornerWidth = deriveDuoCornerWidth({
    deviceType,
    nativeMetrics,
    width: window.width,
    height: window.height,
    split: splitShowing,
    supportsDuoEdgeToEdge: findCatalogApp(baseUrl)?.supportsDuoEdgeToEdge === true,
  });
  const windowHeight = window.height;
  const selectTab = useSelectWorkspaceTab();
  const bodyRef = useRef<ViewInstance>(null);
  const drawerMode = host.portraitDrawerActive;
  const topInset = drawerMode || split ? host.screenTopInset : insets.top;
  const appTopInset = duoCornerWidth > 0 ? 0 : insets.top;
  const mailBottomInset = findCatalogApp(baseUrl)?.app === "mail" ? 12 : 0;

  const leave = (action: () => void) => {
    const controls = getAppViewControls(baseUrl);
    if (controls) controls.leave(action);
    else action();
  };
  const actionsRef = useRef({ back: () => {}, reload: () => {}, chat: () => {} });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps the actions the published surface calls current
  useLayoutEffect(() => {
    actionsRef.current = {
      back: () => leave(() => selectTab("apps")),
      reload: () => showCompanion(key, companion, { reload: true }),
      chat: () => leave(() => setCompanionMode(key, "chat")),
    };
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- registers this thread's app with the pane host; the live page itself belongs to the app view host
  useLayoutEffect(
    () =>
      companion.editor
        ? undefined
        : registerGuest(key, {
            evaluate: (expression) =>
              getAppViewControls(baseUrl)?.guest.evaluate(expression) ??
              Promise.reject(new Error("The app page is not mounted.")),
          }),
    [key, baseUrl, companion.editor],
  );
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- asks the app view host for this thread's app page: an already hosted page is reused as it is, and the pane host hears when it is loaded
  useLayoutEffect(() => {
    openAppsStore.recordOpen(companion.app, companion.editor);
    if (!companion.editor) workspaceAppSnapshots.touch(baseUrl);
    if (isLocalBrowserAppUrl(baseUrl)) {
      reportLoaded(key, companion.loadId);
      return;
    }
    const ask = () =>
      appViewPool.open(baseUrl, {
        ...(companion.editor ? { editor: companion.editor } : {}),
        url: companion.url,
        reload: companion.reload,
        requestId: companion.loadId,
      });
    let hostLoadId = ask();
    const report = () => {
      const app = appViewPool.getState().apps.find((candidate) => candidate.baseUrl === baseUrl);
      // A new sign-in clears every page, this one included: bring it back.
      if (app === undefined) hostLoadId = ask();
      else if (app.loadedId >= hostLoadId) reportLoaded(key, companion.loadId);
    };
    report();
    return appViewPool.subscribe(report);
  }, [
    key,
    baseUrl,
    companion.editor,
    companion.app,
    companion.url,
    companion.reload,
    companion.loadId,
  ]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- logs the launch in development
  useEffect(() => {
    if (launchStartedAt(baseUrl) === null) return;
    const app = appViewPool.getState().apps.find((candidate) => candidate.baseUrl === baseUrl);
    logLaunch(baseUrl, "panel", { loaded: app !== undefined && isLoaded(app) });
  }, [baseUrl]);

  const splitCollapsed = split?.collapsed === true;
  const chatShowing = !split && companion.mode === "chat";
  const chatRight = split ? (split.collapsed ? 0 : split.originX + split.chatWidth) : undefined;
  const surfaceOverlayOpen = useAppSurfaceOverlayOpen();
  const surfaceChromeCollapsed = useAppSurfaceChromeCollapsed();
  const portraitBottomInset =
    surfaceOverlayOpen || surfaceChromeCollapsed
      ? insets.bottom
      : Math.max(insets.bottom, props.bottomReserve);
  const splitLeft = split ? split.originX + split.appLeft : 0;
  const splitRightInset = split
    ? Math.max(0, window.width - (split.originX + split.appLeft + split.appWidth))
    : 0;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- publishes deterministic window frame in drawer and split modes so AppViewHost never tracks drawer transforms
  useLayoutEffect(() => {
    if (drawerMode) {
      setSurfaceFrame({
        top: duoCornerWidth > 0 ? 0 : topInset,
        bottom: Math.max(insets.bottom, portraitBottomInset - mailBottomInset),
        left: sideInsets.left,
        right: sideInsets.right,
      });
      return;
    }
    if (splitShowing) {
      setSurfaceFrame({
        top: duoCornerWidth > 0 ? 0 : topInset,
        bottom: insets.bottom,
        left: splitLeft,
        right: splitRightInset,
      });
    }
  }, [
    drawerMode,
    splitShowing,
    topInset,
    duoCornerWidth,
    mailBottomInset,
    portraitBottomInset,
    sideInsets.left,
    sideInsets.right,
    insets.bottom,
    splitLeft,
    splitRightInset,
  ]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- tells the app view host which app to put on screen, and takes it away when this panel goes
  useLayoutEffect(() => {
    const published = {
      key,
      baseUrl,
      name: companion.name,
      interactive: splitShowing ? true : !chatShowing,
      split: splitShowing,
      splitCollapsed,
      drawerMode,
      duoCornerWidth,
      chatRight,
      latestReply: props.latestReply,
      onBack: () => actionsRef.current.back(),
      onReload: () => actionsRef.current.reload(),
      onChat: () => actionsRef.current.chat(),
    };
    publishAppSurface(published);
    return () => withdrawAppSurface(published);
  }, [
    key,
    baseUrl,
    companion.name,
    chatShowing,
    props.latestReply,
    splitShowing,
    splitCollapsed,
    drawerMode,
    duoCornerWidth,
    chatRight,
  ]);
  usePagerSync(key, chatShowing);
  const pageStyle = useAppPageStyle(key);
  const sampledBackground = useAppBackgroundColor(baseUrl);
  return (
    <>
      {chatShowing && !drawerMode ? (
        <PagerChatOverlay companionKey={key}>
          {/* Floats in the top row between the chat's corner controls, like a title pill. */}
          <View
            pointerEvents="box-none"
            className="absolute inset-x-0 z-20 items-center"
            style={{ top: insets.top + 8 }}
          >
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={gt`Show ${{ name: companion.name }}`}
              onPress={() => setCompanionMode(key, "app")}
              className="max-w-[60%] active:opacity-80"
            >
              <GlassSurface
                chrome="none"
                className="border border-composer-border"
                glassEffectStyle="regular"
                tintColor="transparent"
                fallbackClassName="border border-composer-border bg-composer-surface"
                style={{
                  height: 40,
                  borderRadius: 20,
                  borderCurve: "continuous",
                  flexDirection: "row",
                  alignItems: "center",
                  gap: 7,
                  paddingHorizontal: 12,
                }}
              >
                <AppGlyph icon={findIcon(baseUrl)} size={13} variant="badge" badgeSize={22} />
                <Text className="shrink text-xs font-t3-bold text-foreground" numberOfLines={1}>
                  <T>
                    Showing <Var>{companion.name}</Var>
                  </T>
                </Text>
                <SymbolView
                  name="chevron.right"
                  size={11}
                  tintColorClassName="accent-icon-muted"
                  type="monochrome"
                />
              </GlassSurface>
            </Pressable>
          </View>
        </PagerChatOverlay>
      ) : null}
      {!drawerMode && !splitShowing ? (
        <View
          pointerEvents={chatShowing ? "none" : "auto"}
          className="absolute z-10"
          style={{
            // The app's own top bar sits right under the safe area; the shell draws no header.
            top: appTopInset,
            bottom: Math.max(insets.bottom, portraitBottomInset - mailBottomInset),
            left: 0,
            right: 0,
          }}
        >
          <View
            ref={bodyRef}
            pointerEvents="none"
            style={{ position: "absolute", top: 0, bottom: 0, left: 0, right: 0 }}
            onLayout={() => measureBody(bodyRef, windowHeight, window.width)}
          />
          <Animated.View
            className="flex-1 bg-sheet-solid"
            style={[pageStyle, sampledBackground ? { backgroundColor: sampledBackground } : null]}
          />
        </View>
      ) : null}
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

function AppPicker(props: { readonly companionKey: string; readonly top: number }) {
  const gt = useGT();
  const [open, setOpen] = useState(false);
  const selectTab = useSelectWorkspaceTab();
  const ready = useReadyApps();
  const { enabled: browserEnabled } = useAiBrowserFlags();
  const apps = launcherEnabled ? visibleLauncherApps(ready, { browserEnabled }) : ready;
  if (apps.length === 0) return null;
  return (
    <View
      pointerEvents="box-none"
      className="absolute right-3 z-20 items-end"
      style={{ top: props.top }}
    >
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={gt`Apps`}
        onPress={() => {
          // A phone has one grid, Home, instead of a second list floating over the chat.
          if (usesPhoneChatShell()) selectTab("apps");
          else setOpen((value) => !value);
        }}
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
          {apps.map((app) => (
            <Pressable
              key={app.app}
              accessibilityRole="button"
              accessibilityLabel={gt`Show ${{ name: app.name }}`}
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
