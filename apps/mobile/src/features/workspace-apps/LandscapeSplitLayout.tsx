import * as Haptics from "expo-haptics";
import { useState, type ReactNode } from "react";
import { Pressable, View, useWindowDimensions } from "react-native";
import { GestureDetector, usePanGesture } from "react-native-gesture-handler";
import Animated, {
  Extrapolation,
  ReduceMotion,
  interpolate,
  runOnJS,
  useAnimatedStyle,
  useDerivedValue,
  useSharedValue,
  withSpring,
} from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { T, useGT } from "gt-react-native";

import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { GlassSurface } from "../../components/ui/GlassSurface";
import { OverlayPortal } from "../../components/ui/OverlayPortal";
import { deriveBottomControlInsets } from "../../lib/reserved-regions";
import { useNativeLayoutMetrics } from "../../native/native-layout-metrics";
import { AppsPopoverBackdrop, WideAppsPopover } from "../bottom-row/AppsDock";
import { BOTTOM_ROW_SIDE_GAP } from "../bottom-row/bottomRow";
import { useAdaptiveWorkspaceLayout } from "../layout/AdaptiveWorkspaceLayout";
import { useWorkspaceTabs } from "../layout/workspace/WorkspaceTabsContext";
import type { CompanionSplit } from "./companionHostContext";
import { COMPANION_CHAT_MIN_WIDTH } from "./companionLayout";
import { setLandscapeChatCollapsed, showCompanion, type Companion } from "./companionStore";
import { ConnectWorkspaceSheet } from "./ConnectWorkspaceSheet";
import { getReadyApps, type CatalogApp } from "./mobileApps";
import { AppScopeChip } from "./AppScopeChip";
import { NewChatButton } from "./NewChatButton";
import { appViewPool } from "./warmRuntime";

export const LANDSCAPE_SPLIT_SPRING = {
  damping: 32,
  stiffness: 320,
  mass: 0.9,
  overshootClamping: true,
  reduceMotion: ReduceMotion.System,
} as const;

const COLLAPSED_PILL_HEIGHT = 44;

/**
 * Landscape split workspace (`width > height`, wide enough for split — Duo unfolded landscape &
 * iPad landscape): Chat sidebar on the LEFT, live App main area on the RIGHT, with a subtle
 * resize divider, a native sidebar-header collapse button inside the Chat pane, and a compact
 * Liquid Glass expand pill portaled above `<AppViewHost>` when collapsed.
 */
export function LandscapeSplitLayout(props: {
  readonly companionKey: string;
  readonly companion: Companion;
  readonly split: CompanionSplit;
  readonly onResizeChat: (width: number) => void;
  readonly children: ReactNode;
}) {
  const { companionKey: key, companion, split, onResizeChat } = props;
  const gt = useGT();
  const insets = useSafeAreaInsets();
  const { width: windowWidth, height: windowHeight } = useWindowDimensions();
  const controlInsets = deriveBottomControlInsets(useNativeLayoutMetrics());
  const workspace = useWorkspaceTabs();
  const { openWorkspaceTab } = useAdaptiveWorkspaceLayout();

  const [appsPopoverOpen, setAppsPopoverOpen] = useState(false);
  const [connectWorkspaceOpen, setConnectWorkspaceOpen] = useState(false);
  const startWidth = useSharedValue(split.expandedChatWidth);

  const openProgress = useDerivedValue(() =>
    withSpring(split.collapsed ? 0 : 1, LANDSCAPE_SPLIT_SPRING),
  );

  const expandedChatWidth = split.expandedChatWidth;
  const sidebarOuterStyle = useAnimatedStyle(() => ({
    width: Math.max(0, openProgress.value * expandedChatWidth),
    opacity: interpolate(openProgress.value, [0, 0.3, 1], [0, 0.45, 1], Extrapolation.CLAMP),
  }));

  const sidebarInnerStyle = useAnimatedStyle(() => ({
    transform: [
      {
        translateX: interpolate(
          openProgress.value,
          [0, 1],
          [-expandedChatWidth * 0.28, 0],
          Extrapolation.CLAMP,
        ),
      },
    ],
  }));

  const resizeGesture = usePanGesture({
    enabled: !split.collapsed && !split.fixed,
    activeOffsetX: [-2, 2],
    onActivate: () => {
      startWidth.set(split.chatWidth);
    },
    onUpdate: (event) => runOnJS(onResizeChat)(startWidth.value + event.translationX),
  });

  const selectApp = (app: CatalogApp) => {
    appViewPool.prepare(app.baseUrl);
    showCompanion(key, { ...app, url: app.baseUrl });
    if (workspace && (workspace.settingsOpen || workspace.state.selectedTab !== "threads")) {
      workspace.dispatch({ type: "select", tab: "threads" });
      openWorkspaceTab("threads");
    }
  };

  const toggleCollapsed = () => {
    void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
    setAppsPopoverOpen(false);
    setLandscapeChatCollapsed(!split.collapsed);
  };

  const availableWidth =
    windowWidth - controlInsets.left - controlInsets.right - BOTTOM_ROW_SIDE_GAP * 2;
  const showOverlayControls = !(workspace?.settingsOpen ?? false);

  return (
    <View className="flex-1 flex-row">
      <Animated.View
        testID="landscape-chat-sidebar"
        pointerEvents={split.collapsed ? "none" : "auto"}
        accessibilityElementsHidden={split.collapsed}
        importantForAccessibility={split.collapsed ? "no-hide-descendants" : "auto"}
        style={[{ height: "100%", overflow: "hidden" }, sidebarOuterStyle]}
      >
        <Animated.View style={[{ flex: 1, width: expandedChatWidth }, sidebarInnerStyle]}>
          {props.children}
          {!split.collapsed ? (
            <View
              pointerEvents="box-none"
              style={{
                position: "absolute",
                top: insets.top + 8 + COLLAPSED_PILL_HEIGHT + 8,
                left: 12,
                right: 12,
                zIndex: 30,
                flexDirection: "row",
              }}
            >
              <AppScopeChip
                companionKey={key}
                baseUrl={companion.baseUrl}
                name={companion.name}
                showSelection
              />
            </View>
          ) : null}
          {showOverlayControls && !split.collapsed ? (
            <View
              pointerEvents="box-none"
              style={{
                position: "absolute",
                top: insets.top + 8,
                right: 12,
                zIndex: 30,
              }}
            >
              <GlassSurface
                chrome="none"
                className="border border-composer-border"
                glassEffectStyle="regular"
                tintColor="transparent"
                fallbackClassName="border border-composer-border bg-composer-surface"
                style={{
                  height: COLLAPSED_PILL_HEIGHT,
                  borderRadius: COLLAPSED_PILL_HEIGHT / 2,
                  borderCurve: "continuous",
                  flexDirection: "row",
                  alignItems: "center",
                  paddingHorizontal: 2,
                }}
              >
                <NewChatButton companionKey={key} size={40} />
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={gt("Collapse chat sidebar")}
                  accessibilityState={{ expanded: true }}
                  hitSlop={4}
                  onPress={toggleCollapsed}
                  className="items-center justify-center rounded-full active:opacity-70"
                  style={{ width: 40, height: 40 }}
                >
                  <SymbolView
                    name="sidebar.left"
                    size={18}
                    tintColorClassName="accent-icon"
                    type="monochrome"
                  />
                </Pressable>
              </GlassSurface>
            </View>
          ) : null}
        </Animated.View>
      </Animated.View>

      {!split.collapsed && !split.fixed ? (
        <GestureDetector gesture={resizeGesture}>
          <View
            accessible
            accessibilityRole="adjustable"
            accessibilityLabel={gt("Chat width")}
            accessibilityHint={gt("Drag to resize the chat and app panes")}
            accessibilityValue={{
              min: COMPANION_CHAT_MIN_WIDTH,
              max: Math.max(COMPANION_CHAT_MIN_WIDTH, split.totalWidth - 332),
              now: Math.round(split.chatWidth),
            }}
            accessibilityActions={[{ name: "increment" }, { name: "decrement" }]}
            onAccessibilityAction={(event) =>
              onResizeChat(
                split.chatWidth + (event.nativeEvent.actionName === "increment" ? 32 : -32),
              )
            }
            hitSlop={{ left: 16, right: 16 }}
            className="absolute bottom-0 top-0 z-30 items-center justify-center bg-screen"
            style={{ left: split.chatWidth, width: split.dividerWidth }}
          >
            <View className="absolute bottom-0 top-0 w-px bg-border/60" />
            <View className="h-7 w-[3px] rounded-full bg-border" />
          </View>
        </GestureDetector>
      ) : null}

      {showOverlayControls && split.collapsed ? (
        <OverlayPortal>
          <View
            pointerEvents="box-none"
            style={{
              position: "absolute",
              top: 0,
              left: 0,
              right: 0,
              bottom: 0,
              zIndex: 30,
              elevation: 20,
            }}
          >
            {appsPopoverOpen ? (
              <View
                pointerEvents="box-none"
                style={{
                  position: "absolute",
                  top: 0,
                  left: 0,
                  right: 0,
                  bottom: 0,
                  zIndex: 100,
                  elevation: 26,
                }}
              >
                <AppsPopoverBackdrop onDismiss={() => setAppsPopoverOpen(false)} />
                <View
                  pointerEvents="box-none"
                  style={{
                    position: "absolute",
                    left: controlInsets.left + BOTTOM_ROW_SIDE_GAP,
                    bottom:
                      Math.max(insets.bottom, controlInsets.bottom, 12) + COLLAPSED_PILL_HEIGHT + 8,
                  }}
                >
                  <WideAppsPopover
                    activeAppId={companion.app}
                    maxWidth={availableWidth}
                    maxHeight={Math.min(420, Math.round(windowHeight * 0.62))}
                    onSelectApp={(app) => {
                      selectApp(app);
                      setAppsPopoverOpen(false);
                    }}
                    onConnectWorkspace={() => {
                      setAppsPopoverOpen(false);
                      setConnectWorkspaceOpen(true);
                    }}
                    onOpenSettings={() => {
                      setAppsPopoverOpen(false);
                      openWorkspaceTab("settings");
                    }}
                    onClose={() => setAppsPopoverOpen(false)}
                  />
                </View>
              </View>
            ) : null}

            <View
              pointerEvents="box-none"
              style={{
                position: "absolute",
                left: controlInsets.left + BOTTOM_ROW_SIDE_GAP,
                bottom: Math.max(insets.bottom, controlInsets.bottom, 12),
              }}
            >
              <GlassSurface
                chrome="none"
                className="border border-composer-border"
                glassEffectStyle="regular"
                tintColor="transparent"
                fallbackClassName="border border-composer-border bg-composer-surface"
                style={{
                  height: COLLAPSED_PILL_HEIGHT,
                  borderRadius: COLLAPSED_PILL_HEIGHT / 2,
                  borderCurve: "continuous",
                  flexDirection: "row",
                  alignItems: "center",
                  paddingHorizontal: 5,
                  gap: 4,
                }}
              >
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={gt("Expand chat sidebar")}
                  accessibilityState={{ expanded: false }}
                  hitSlop={4}
                  onPress={toggleCollapsed}
                  className="h-9 flex-row items-center gap-2 rounded-full px-3 active:opacity-70"
                >
                  <SymbolView
                    name="sidebar.left"
                    size={17}
                    tintColorClassName="accent-icon"
                    type="monochrome"
                  />
                  <Text className="text-xs font-t3-bold text-foreground">
                    <T>Chat</T>
                  </Text>
                </Pressable>
                <View className="h-5 w-px bg-border" />
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={appsPopoverOpen ? gt("Hide all apps") : gt("Show all apps")}
                  accessibilityState={{
                    expanded: appsPopoverOpen,
                    selected: appsPopoverOpen,
                  }}
                  hitSlop={4}
                  onPress={() => {
                    void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
                    setAppsPopoverOpen((value) => !value);
                  }}
                  className={
                    appsPopoverOpen
                      ? "size-9 items-center justify-center rounded-full bg-primary/15 active:opacity-70"
                      : "size-9 items-center justify-center rounded-full active:opacity-70"
                  }
                >
                  <SymbolView
                    name="square.grid.2x2"
                    size={17}
                    tintColorClassName={appsPopoverOpen ? "accent-primary" : "accent-icon"}
                    type="monochrome"
                  />
                </Pressable>
              </GlassSurface>
            </View>
          </View>
        </OverlayPortal>
      ) : null}

      {connectWorkspaceOpen ? (
        <ConnectWorkspaceSheet
          onConnected={(connected) => {
            const first =
              getReadyApps().find(
                (candidate) =>
                  candidate.workspaceId === connected.workspaceId &&
                  candidate.baseUrl.endsWith("/dispatch"),
              ) ??
              getReadyApps().find((candidate) => candidate.workspaceId === connected.workspaceId);
            if (first) selectApp(first);
          }}
          onClose={() => setConnectWorkspaceOpen(false)}
        />
      ) : null}
    </View>
  );
}
