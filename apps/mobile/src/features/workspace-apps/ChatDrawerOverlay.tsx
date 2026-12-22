import type { VoiceInputState } from "@t3tools/client-runtime/voice-input";
import { NavigationContext, NavigationRouteContext } from "@react-navigation/native";
import * as Haptics from "expo-haptics";
import { use, useLayoutEffect, useMemo, useRef, type ReactNode } from "react";
import { Keyboard, Pressable, View, useWindowDimensions } from "react-native";
import { GestureDetector, usePanGesture } from "react-native-gesture-handler";
import Animated, {
  Extrapolation,
  ReduceMotion,
  cancelAnimation,
  interpolate,
  makeMutable,
  runOnJS,
  useAnimatedStyle,
  useSharedValue,
  withSpring,
  type SharedValue,
} from "react-native-reanimated";
import { SafeAreaInsetsContext, useSafeAreaInsets } from "react-native-safe-area-context";
import { T, useGT, useMessages } from "gt-react-native";

import { AppActivityIndicator } from "../../components/ui/AppActivityIndicator";
import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import {
  ChatDrawerGestureContext,
  type ChatDrawerGestureState,
} from "../../components/ui/ChatDrawerGestureContext";
import { GlassSurface } from "../../components/ui/GlassSurface";
import { OverlayPortal } from "../../components/ui/OverlayPortal";
import {
  ComposerDictationButton,
  ComposerDictationError,
  VoiceWaveform,
} from "../voice-input/ComposerDictationControl";
import { resolveVoiceComposerPresentation } from "../voice-input/voiceInputPresentation";
import {
  deriveFullWidthBottomBarInsets,
  type NativeLayoutMetrics,
} from "../../lib/reserved-regions";
import { useNativeLayoutMetrics } from "../../native/native-layout-metrics";
import {
  NativeWorkspaceTabActivityContext,
  WorkspaceSlotOptionsContext,
} from "../../native/v5-workspace-context";
import { useBottomRowEnabled } from "../bottom-row/bottomRow";
import {
  AdaptiveWorkspaceContext,
  WorkspacePaneStateContext,
} from "../layout/adaptive-workspace-context";
import { useSelectWorkspaceTab } from "../layout/workspace/useSelectWorkspaceTab";
import { WorkspaceTabsContext } from "../layout/workspace/WorkspaceTabsContext";
import { useAppearancePreferences } from "../settings/appearance/AppearancePreferencesProvider";
import { useActiveAppBackgroundColor } from "./appViewSurface";
import { AppGlyph } from "./AppGlyph";
import { CompanionHostContext, SplitContext } from "./companionHostContext";
import { setCompanionMode, type Companion } from "./companionStore";
import { findCatalogApp } from "./mobileApps";
import { NewChatButton } from "./NewChatButton";

export const CHAT_DRAWER_HEIGHT_FRACTION = 0.85;
export const CHAT_DRAWER_OPEN_THRESHOLD = 0.18;
export const CHAT_DRAWER_VELOCITY_THRESHOLD = 450;
export const CHAT_DRAWER_SPRING = {
  damping: 30,
  stiffness: 320,
  mass: 0.9,
  overshootClamping: true,
  reduceMotion: ReduceMotion.System,
} as const;

const DRAWER_TOP_RADIUS = 28;
const DRAWER_HEADER_TOP_INSET = 4;
const DRAWER_BACKDROP_MAX_OPACITY = 0.36;

export function drawerHeightForViewport(
  windowHeight: number,
  metrics?: NativeLayoutMetrics | null,
): number {
  // The sheet can share the composer's width below a vertical status bar on Duo.
  const statusHeight =
    metrics && metrics.verticalBarEdge !== "none"
      ? Math.max(
          0,
          ...metrics.reservedRegions
            .filter((r) => r.kind === "occlusion" && r.y <= 0 && r.height < windowHeight / 2)
            .map((r) => r.y + r.height),
        )
      : 0;
  return Math.max(
    0,
    Math.min(Math.round(windowHeight * CHAT_DRAWER_HEIGHT_FRACTION), windowHeight - statusHeight),
  );
}

export function drawerDragProgress(
  startOpen: boolean,
  translationY: number,
  drawerHeight: number,
): number {
  "worklet";
  if (drawerHeight <= 0) return startOpen ? 1 : 0;
  const base = startOpen ? 1 : 0;
  // Dragging upward (negative translationY) increases progress toward 1; downward decreases toward 0.
  const next = base - translationY / drawerHeight;
  return Math.min(1, Math.max(0, next));
}

export function drawerGestureCommits(
  startOpen: boolean,
  translationY: number,
  velocityY: number,
  drawerHeight: number,
  canceled: boolean,
): boolean {
  "worklet";
  if (canceled || drawerHeight <= 0) return false;
  if (!startOpen) {
    return (
      -translationY > drawerHeight * CHAT_DRAWER_OPEN_THRESHOLD ||
      -velocityY > CHAT_DRAWER_VELOCITY_THRESHOLD
    );
  }
  return (
    translationY > drawerHeight * CHAT_DRAWER_OPEN_THRESHOLD ||
    velocityY > CHAT_DRAWER_VELOCITY_THRESHOLD
  );
}

const progressByKey = new Map<string, SharedValue<number>>();
const gestureTargetByKey = new Map<string, number>();

export { ChatDrawerGestureContext, type ChatDrawerGestureState };

export function canBodyGestureDismissDrawer(isScrollable: boolean, scrollOffsetY: number): boolean {
  "worklet";
  return !isScrollable || scrollOffsetY <= 2;
}

/** 0 = collapsed to bottom chat bar, 1 = open 85% drawer above live app. */
export function chatDrawerProgress(key: string): SharedValue<number> {
  let value = progressByKey.get(key);
  if (!value) progressByKey.set(key, (value = makeMutable(0)));
  return value;
}

export interface PortraitBottomBarVoiceProps {
  readonly isAvailable: boolean;
  readonly disabled?: boolean;
  readonly state: VoiceInputState;
  readonly audioLevels: SharedValue<ReadonlyArray<number>>;
  readonly onStart: () => void;
  readonly onConfirm: () => void;
  readonly onCancel: () => void;
}

/**
 * Reusable Liquid Glass bottom chat bar with native grabber handle, upward flick gesture,
 * and inline T3 Code talk-to-send dictation controls so users can record and send without
 * sliding up the drawer. Rendered inside OverlayPortal above AppViewHost.
 */
export function PortraitBottomChatBar(props: {
  readonly companionKey: string;
  readonly appName: string;
  readonly editOnMac?: boolean;
  readonly editPlaceholder?: string;
  readonly statusLabel?: string;
  readonly savedBanner?: {
    readonly label: string;
    readonly onReopen: () => void;
  };
  readonly height?: number;
  readonly running?: boolean;
  readonly stopAction?: ReactNode;
  readonly voice?: PortraitBottomBarVoiceProps;
  readonly onOpenDrawer: (options?: { readonly focusComposer?: boolean }) => void;
}) {
  const gt = useGT();
  const resolveMessage = useMessages();
  const { height: windowHeight } = useWindowDimensions();
  const drawerHeight = drawerHeightForViewport(windowHeight, useNativeLayoutMetrics());
  const progress = chatDrawerProgress(props.companionKey);

  const voice = props.voice;
  const voicePresentation = voice
    ? resolveVoiceComposerPresentation(voice.state, resolveMessage)
    : null;
  const dictating =
    voice !== undefined &&
    (voice.state.phase === "recording" ||
      voice.state.phase === "transcribing" ||
      voice.state.phase === "post-processing");
  const voiceError = voice && voice.state.phase === "error" ? voice.state.error : null;

  const openDrawer = (focusComposer: boolean, fromGesture = false) => {
    if (fromGesture) gestureTargetByKey.set(props.companionKey, 1);
    void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
    props.onOpenDrawer({ focusComposer });
  };

  const flickUpGesture = usePanGesture({
    enabled: !dictating,
    activeOffsetY: [-8, 10_000],
    failOffsetX: [-18, 18],
    onUpdate: (event) => {
      progress.set(drawerDragProgress(false, event.translationY, drawerHeight));
    },
    onDeactivate: (event) => {
      const commit = drawerGestureCommits(
        false,
        event.translationY,
        event.velocityY,
        drawerHeight,
        event.canceled,
      );
      progress.set(withSpring(commit ? 1 : 0, CHAT_DRAWER_SPRING));
      if (commit) runOnJS(openDrawer)(false, true);
    },
  });

  const barHeight = props.height ?? 54;

  return (
    <View className="min-w-0 flex-1">
      {props.savedBanner ? (
        <View className="mb-2">
          <GlassSurface
            chrome="none"
            className="border border-composer-border"
            glassEffectStyle="regular"
            tintColor="transparent"
            fallbackClassName="border border-composer-border bg-composer-surface"
            style={{
              borderRadius: 24,
              borderCurve: "continuous",
              overflow: "hidden",
            }}
          >
            <View className="flex-row items-center justify-between gap-3 py-2 pl-4 pr-2">
              <View className="min-w-0 flex-1 flex-row items-center gap-2">
                <SymbolView
                  name="checkmark"
                  size={15}
                  tintColorClassName="accent-success-foreground"
                  type="monochrome"
                />
                <Text
                  className="min-w-0 flex-1 text-sm font-t3-bold text-foreground"
                  numberOfLines={1}
                >
                  {props.savedBanner.label}
                </Text>
              </View>
              <Button
                size="compact"
                tone="primary"
                label={gt`Reopen`}
                onPress={props.savedBanner.onReopen}
              />
            </View>
          </GlassSurface>
        </View>
      ) : null}
      {voiceError && voice ? (
        <View className="mb-2">
          <GlassSurface
            chrome="none"
            className="border border-composer-border"
            glassEffectStyle="regular"
            tintColor="transparent"
            fallbackClassName="border border-composer-border bg-composer-surface"
            style={{
              borderRadius: 20,
              borderCurve: "continuous",
              overflow: "hidden",
            }}
          >
            <ComposerDictationError
              error={voiceError}
              code={voice.state.phase === "error" ? voice.state.errorCode : undefined}
              onDismiss={voice.onCancel}
            />
          </GlassSurface>
        </View>
      ) : null}
      <GestureDetector gesture={flickUpGesture}>
        <GlassSurface
          chrome="none"
          className="border border-composer-border"
          glassEffectStyle="regular"
          tintColor="transparent"
          fallbackClassName="border border-composer-border bg-composer-surface"
          style={{
            height: barHeight,
            borderRadius: barHeight / 2,
            borderCurve: "continuous",
            justifyContent: "center",
            overflow: "hidden",
          }}
        >
          {!dictating ? (
            <View
              pointerEvents="none"
              className="items-center"
              style={{ position: "absolute", top: 5, left: 0, right: 0 }}
            >
              <View className="h-1 w-9 rounded-full bg-border" />
            </View>
          ) : null}

          <View className="flex-1 flex-row items-center">
            {dictating && voice ? (
              <View className="min-w-0 flex-1 justify-center pl-4 pr-2">
                <VoiceWaveform audioLevels={voice.audioLevels} height={24} />
              </View>
            ) : (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={
                  props.editPlaceholder
                    ? props.editPlaceholder
                    : props.editOnMac
                      ? gt`Edit ${{ app: props.appName }}…`
                      : gt`Open chat about ${{ name: props.appName }}`
                }
                accessibilityHint={gt`Tap or swipe up to open the chat drawer`}
                onPress={() => openDrawer(!props.running)}
                className="mt-1 min-w-0 flex-1 flex-row items-center gap-2.5 self-stretch pl-3.5 pr-1 active:opacity-80"
              >
                {props.running ? (
                  <>
                    <AppActivityIndicator size="small" colorClassName="accent-primary" />
                    <Text
                      className="min-w-0 flex-1 text-sm font-t3-medium text-foreground"
                      numberOfLines={1}
                    >
                      {props.statusLabel ?? <T>Working</T>}
                    </Text>
                  </>
                ) : (
                  <>
                    <SymbolView
                      name="bubble.left"
                      size={16}
                      tintColorClassName="accent-icon"
                      type="monochrome"
                    />
                    <Text
                      className="min-w-0 flex-1 text-sm font-t3-medium text-foreground-muted"
                      numberOfLines={1}
                    >
                      {props.editPlaceholder
                        ? props.editPlaceholder
                        : props.editOnMac
                          ? gt`Edit ${{ app: props.appName }}…`
                          : gt`Ask about ${{ name: props.appName }}…`}
                    </Text>
                  </>
                )}
              </Pressable>
            )}

            {props.running && props.stopAction ? (
              <View className="pr-1">{props.stopAction}</View>
            ) : voice && voicePresentation ? (
              <View className="pr-1">
                <ComposerDictationButton
                  state={voice.state}
                  statusLabel={voicePresentation.statusLabel}
                  isAvailable={voice.isAvailable}
                  disabled={voice.disabled}
                  onStart={voice.onStart}
                  onStop={voice.onConfirm}
                  onCancel={voice.onCancel}
                />
              </View>
            ) : (
              <View pointerEvents="none" className="mt-1 pr-3.5">
                <SymbolView
                  name="chevron.up"
                  size={13}
                  tintColorClassName="accent-icon-muted"
                  type="monochrome"
                />
              </View>
            )}
          </View>
        </GlassSurface>
      </GestureDetector>
    </View>
  );
}

/**
 * Portrait (~85% height) native Chat Drawer portaled inside `<OverlayPortal>` ABOVE `<AppViewHost>`.
 * Used for ALL portrait viewports (`height >= width`), including iPhone, Duo folded, Duo unfolded
 * portrait, and iPad portrait. Keeps the live app mounted and peeking at the top 15%.
 */
export function ChatDrawerOverlay(props: {
  readonly companionKey: string;
  readonly companion: Companion;
  readonly screenTopInset: number;
  readonly children: ReactNode;
}) {
  const { companionKey: key, companion } = props;
  const gt = useGT();
  const { height: windowHeight } = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const { themeAppearance } = useAppearancePreferences();
  const bottomRow = useBottomRowEnabled();
  const selectTab = useSelectWorkspaceTab();
  const nativeMetrics = useNativeLayoutMetrics();
  const controlInsets = deriveFullWidthBottomBarInsets(nativeMetrics);
  const activeAppBackground = useActiveAppBackgroundColor(themeAppearance);
  const scrollOffsetY = useSharedValue(0);
  const isScrollable = useSharedValue(false);
  const bodyDragging = useSharedValue(false);
  const drawerGestureState = useMemo<ChatDrawerGestureState>(
    () => ({ scrollOffsetY, isScrollable }),
    [scrollOffsetY, isScrollable],
  );

  // Forward navigation and workspace contexts into the OverlayPortal host subtree.
  const navigation = use(NavigationContext);
  const route = use(NavigationRouteContext);
  const workspaceTabs = use(WorkspaceTabsContext);
  const adaptiveWorkspace = use(AdaptiveWorkspaceContext);
  const workspacePaneState = use(WorkspacePaneStateContext);
  const slotOptions = use(WorkspaceSlotOptionsContext);
  const tabActivity = use(NativeWorkspaceTabActivityContext);
  const hostContext = use(CompanionHostContext);
  const splitContext = use(SplitContext);

  const open = companion.mode === "chat";
  const drawerHeight = drawerHeightForViewport(windowHeight, nativeMetrics);
  const topPeekHeight = Math.max(0, windowHeight - drawerHeight);
  const progress = chatDrawerProgress(key);
  const firstSync = useRef(true);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- drives the shared Reanimated drawer progress from companion mode
  useLayoutEffect(() => {
    const target = open ? 1 : 0;
    if (firstSync.current) {
      progress.set(target);
      firstSync.current = false;
      return;
    }
    if (gestureTargetByKey.get(key) === target) {
      gestureTargetByKey.delete(key);
      return;
    }
    gestureTargetByKey.delete(key);
    progress.set(withSpring(target, CHAT_DRAWER_SPRING));
  }, [key, open, progress]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- resets shared drawer progress cleanly on unmount
  useLayoutEffect(
    () => () => {
      gestureTargetByKey.delete(key);
      cancelAnimation(progress);
      progress.set(0);
    },
    [key, progress],
  );

  const collapseDrawerFromGesture = () => {
    gestureTargetByKey.set(key, 0);
    Keyboard.dismiss();
    void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
    setCompanionMode(key, "app");
  };

  const collapseDrawer = () => {
    Keyboard.dismiss();
    void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
    setCompanionMode(key, "app");
  };

  const openDrawer = () => {
    setCompanionMode(key, "chat");
  };

  const flickDownGesture = usePanGesture({
    enabled: open,
    activeOffsetY: [-10_000, 8],
    failOffsetX: [-18, 18],
    onUpdate: (event) => {
      progress.set(drawerDragProgress(true, event.translationY, drawerHeight));
    },
    onDeactivate: (event) => {
      const commit = drawerGestureCommits(
        true,
        event.translationY,
        event.velocityY,
        drawerHeight,
        event.canceled,
      );
      progress.set(withSpring(commit ? 0 : 1, CHAT_DRAWER_SPRING));
      if (commit) runOnJS(collapseDrawerFromGesture)();
    },
  });

  const bodyDismissGesture = usePanGesture({
    enabled: open,
    activeOffsetY: [-10_000, 10],
    failOffsetX: [-18, 18],
    onBegin: () => {
      bodyDragging.set(canBodyGestureDismissDrawer(isScrollable.value, scrollOffsetY.value));
    },
    onActivate: () => {
      bodyDragging.set(canBodyGestureDismissDrawer(isScrollable.value, scrollOffsetY.value));
    },
    onUpdate: (event) => {
      if (!bodyDragging.value) return;
      if (event.translationY < 0) return;
      progress.set(drawerDragProgress(true, event.translationY, drawerHeight));
    },
    onDeactivate: (event) => {
      if (!bodyDragging.value) return;
      bodyDragging.set(false);
      const commit = drawerGestureCommits(
        true,
        event.translationY,
        event.velocityY,
        drawerHeight,
        event.canceled,
      );
      progress.set(withSpring(commit ? 0 : 1, CHAT_DRAWER_SPRING));
      if (commit) runOnJS(collapseDrawerFromGesture)();
    },
  });

  const backdropStyle = useAnimatedStyle(() => ({
    opacity: interpolate(
      progress.value,
      [0, 1],
      [0, DRAWER_BACKDROP_MAX_OPACITY],
      Extrapolation.CLAMP,
    ),
  }));

  const sheetStyle = useAnimatedStyle(() => ({
    transform: [
      {
        translateY: interpolate(progress.value, [0, 1], [drawerHeight, 0], Extrapolation.CLAMP),
      },
    ],
  }));

  const appIcon = companion.editor?.id ?? findCatalogApp(companion.baseUrl)?.icon;
  const drawerInsets = useMemo(
    () => ({
      top: DRAWER_HEADER_TOP_INSET,
      right: 0,
      bottom: insets.bottom,
      left: 0,
    }),
    [insets.bottom],
  );
  const dynamicBgStyle = activeAppBackground ? { backgroundColor: activeAppBackground } : undefined;

  let bridgedChildren: ReactNode = (
    <ChatDrawerGestureContext value={drawerGestureState}>
      <SafeAreaInsetsContext value={drawerInsets}>{props.children}</SafeAreaInsetsContext>
    </ChatDrawerGestureContext>
  );
  bridgedChildren = (
    <CompanionHostContext value={hostContext}>
      <SplitContext value={splitContext}>{bridgedChildren}</SplitContext>
    </CompanionHostContext>
  );
  if (workspaceTabs) {
    bridgedChildren = (
      <WorkspaceTabsContext value={workspaceTabs}>{bridgedChildren}</WorkspaceTabsContext>
    );
  }
  bridgedChildren = (
    <AdaptiveWorkspaceContext value={adaptiveWorkspace}>
      <WorkspacePaneStateContext value={workspacePaneState}>
        {bridgedChildren}
      </WorkspacePaneStateContext>
    </AdaptiveWorkspaceContext>
  );
  if (slotOptions) {
    bridgedChildren = (
      <WorkspaceSlotOptionsContext value={slotOptions}>
        {bridgedChildren}
      </WorkspaceSlotOptionsContext>
    );
  }
  if (tabActivity) {
    bridgedChildren = (
      <NativeWorkspaceTabActivityContext value={tabActivity}>
        {bridgedChildren}
      </NativeWorkspaceTabActivityContext>
    );
  }
  if (route) {
    bridgedChildren = (
      <NavigationRouteContext value={route}>{bridgedChildren}</NavigationRouteContext>
    );
  }
  if (navigation) {
    bridgedChildren = <NavigationContext value={navigation}>{bridgedChildren}</NavigationContext>;
  }

  return (
    <OverlayPortal>
      <View
        pointerEvents="box-none"
        style={{
          position: "absolute",
          top: 0,
          left: 0,
          right: 0,
          bottom: 0,
          zIndex: 10,
          elevation: 16,
        }}
      >
        {/* Subtle dimmed backdrop over the live app's top 15% peek */}
        <Animated.View
          pointerEvents={open ? "auto" : "none"}
          style={[
            {
              position: "absolute",
              top: 0,
              left: 0,
              right: 0,
              bottom: 0,
              backgroundColor: "#000000",
            },
            backdropStyle,
          ]}
        >
          {open ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={gt`Return to ${{ name: companion.name }}`}
              accessibilityHint={gt`Closes the chat drawer to show the live app`}
              onPress={collapseDrawer}
              style={{ position: "absolute", top: 0, left: 0, right: 0, height: topPeekHeight }}
            />
          ) : null}
        </Animated.View>

        {/* Native 85%-height Chat Drawer sheet above AppViewHost */}
        <Animated.View
          testID="chat-drawer-sheet"
          renderToHardwareTextureAndroid
          pointerEvents={open ? "auto" : "none"}
          accessibilityElementsHidden={!open}
          importantForAccessibility={open ? "auto" : "no-hide-descendants"}
          className="border-t border-border bg-screen"
          style={[
            {
              position: "absolute",
              left: controlInsets.left,
              right: controlInsets.right,
              bottom: 0,
              height: drawerHeight,
              borderTopLeftRadius: DRAWER_TOP_RADIUS,
              borderTopRightRadius: DRAWER_TOP_RADIUS,
              borderCurve: "continuous",
              overflow: "hidden",
              elevation: 24,
            },
            dynamicBgStyle,
            sheetStyle,
          ]}
        >
          <GestureDetector gesture={flickDownGesture}>
            <View
              collapsable={false}
              className="items-center border-b border-border-subtle bg-screen pb-2 pt-2.5"
              style={dynamicBgStyle}
            >
              <View className="absolute left-4 top-5">
                <NewChatButton companionKey={key} />
              </View>
              <View className="mb-2 h-1.5 w-10 rounded-full bg-border" />
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={gt`Collapse chat drawer`}
                accessibilityHint={gt`Swipe down or tap to return to ${{ name: companion.name }}`}
                hitSlop={8}
                onPress={collapseDrawer}
                className="max-w-[56%] flex-row items-center gap-1.5 rounded-full border border-border-subtle bg-card/90 px-3 py-1 active:opacity-75"
              >
                <AppGlyph icon={appIcon} size={12} variant="badge" badgeSize={18} />
                <Text className="shrink text-xs font-t3-medium text-foreground" numberOfLines={1}>
                  {companion.name}
                </Text>
                <SymbolView
                  name="chevron.down"
                  size={11}
                  tintColorClassName="accent-icon-muted"
                  type="monochrome"
                />
              </Pressable>
            </View>
          </GestureDetector>

          <GestureDetector gesture={bodyDismissGesture}>
            <View collapsable={false} className="min-h-0 flex-1">
              {bridgedChildren}
            </View>
          </GestureDetector>
        </Animated.View>

        {/* Fallback ever-present bottom bar on iPad Portrait / Android where AgentNativeBottomRow is off */}
        {!bottomRow && !open ? (
          <View
            pointerEvents="box-none"
            style={{
              position: "absolute",
              left: controlInsets.left + 16,
              right: controlInsets.right + 16,
              bottom: Math.max(insets.bottom, controlInsets.bottom, 12),
              flexDirection: "row",
              alignItems: "center",
              gap: 8,
            }}
          >
            <PortraitBottomChatBar
              companionKey={key}
              appName={companion.name}
              onOpenDrawer={openDrawer}
            />
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={gt`Apps`}
              onPress={() => {
                void Haptics.selectionAsync().catch(() => {});
                selectTab("apps");
              }}
              className="active:opacity-75"
            >
              <GlassSurface
                pointerEvents="none"
                chrome="none"
                className="items-center justify-center border border-composer-border"
                glassEffectStyle="regular"
                tintColor="transparent"
                fallbackClassName="border border-composer-border bg-composer-surface"
                style={{
                  width: 54,
                  height: 54,
                  borderRadius: 27,
                  borderCurve: "continuous",
                }}
              >
                <SymbolView
                  name="square.grid.2x2"
                  size={18}
                  tintColorClassName="accent-icon"
                  type="monochrome"
                />
              </GlassSurface>
            </Pressable>
          </View>
        ) : null}
      </View>
    </OverlayPortal>
  );
}
