import { NavigationContext, useIsFocused } from "@react-navigation/native";
import { useGT } from "gt-react-native";
import { use, useLayoutEffect, useRef, type ReactNode } from "react";
import { Keyboard, Pressable, StyleSheet, View, useWindowDimensions } from "react-native";
import { GestureDetector, usePanGesture } from "react-native-gesture-handler";
import Animated, {
  ReduceMotion,
  cancelAnimation,
  runOnJS,
  useAnimatedStyle,
  useSharedValue,
  withSpring,
} from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { OverlayPortal } from "../../components/ui/OverlayPortal";
import { useHardwareBack } from "../../lib/backHandler";
import { FloatingIconButton } from "../bottom-row/ShellControls";
import { AdaptiveWorkspaceContext } from "../layout/adaptive-workspace-context";

const CHAT_SIDEBAR_SPRING = {
  damping: 34,
  stiffness: 420,
  mass: 0.75,
  overshootClamping: true,
  reduceMotion: ReduceMotion.System,
} as const;

export function ChatSidebar(props: {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly children: ReactNode;
}) {
  const gt = useGT();
  const navigation = use(NavigationContext);
  const workspace = use(AdaptiveWorkspaceContext);
  const focused = useIsFocused();
  const insets = useSafeAreaInsets();
  const window = useWindowDimensions();
  const width = Math.min(360, window.width - 52);
  const progress = useSharedValue(0);
  const open = focused && props.open;
  const firstSync = useRef(true);
  const gestureTarget = useRef<number | null>(null);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps the UI-thread position aligned with button actions and route focus without restarting active gesture springs
  useLayoutEffect(() => {
    const target = focused && open ? 1 : 0;
    if (firstSync.current) {
      progress.set(target);
      firstSync.current = false;
      return;
    }
    if (!focused) {
      gestureTarget.current = null;
      cancelAnimation(progress);
      progress.set(0);
      return;
    }
    if (gestureTarget.current === target) {
      gestureTarget.current = null;
      return;
    }
    gestureTarget.current = null;
    progress.set(withSpring(target, CHAT_SIDEBAR_SPRING));
  }, [focused, open, progress]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- cancels any running sidebar animation cleanly on unmount
  useLayoutEffect(
    () => () => {
      gestureTarget.current = null;
      cancelAnimation(progress);
    },
    [progress],
  );

  const changeOpen = (next: boolean, fromGesture = false) => {
    if (fromGesture) gestureTarget.current = next ? 1 : 0;
    Keyboard.dismiss();
    props.onOpenChange(next);
  };
  const close = () => changeOpen(false);
  useHardwareBack(open, () => {
    close();
    return true;
  });

  const edgeGesture = usePanGesture({
    enabled: focused && !open,
    activeOffsetX: [-10_000, 8],
    failOffsetY: [-14, 14],
    onBegin: () => {
      cancelAnimation(progress);
    },
    onUpdate: ({ translationX }) => {
      progress.set(Math.max(0, Math.min(1, translationX / width)));
    },
    onDeactivate: ({ translationX, velocityX, canceled }) => {
      const commit = !canceled && translationX + Math.max(0, velocityX) * 0.16 > width * 0.35;
      progress.set(
        withSpring(commit ? 1 : 0, {
          ...CHAT_SIDEBAR_SPRING,
          velocity: width > 0 ? velocityX / width : 0,
        }),
      );
      if (commit) runOnJS(changeOpen)(true, true);
    },
  });
  const dismissGesture = usePanGesture({
    enabled: open,
    activeOffsetX: [-8, 10_000],
    failOffsetY: [-14, 14],
    onBegin: () => {
      cancelAnimation(progress);
    },
    onUpdate: ({ translationX }) => {
      progress.set(Math.max(0, Math.min(1, 1 + translationX / width)));
    },
    onDeactivate: ({ translationX, velocityX, canceled }) => {
      const commit = !canceled && translationX + Math.min(0, velocityX) * 0.16 < -width * 0.35;
      progress.set(
        withSpring(commit ? 0 : 1, {
          ...CHAT_SIDEBAR_SPRING,
          velocity: width > 0 ? velocityX / width : 0,
        }),
      );
      if (commit) runOnJS(changeOpen)(false, true);
    },
  });
  const backdropStyle = useAnimatedStyle(() => ({ opacity: progress.value }));
  const panelStyle = useAnimatedStyle(() => ({
    transform: [{ translateX: (progress.value - 1) * width }],
  }));

  if (!focused) return null;
  return (
    <>
      {!open ? (
        <GestureDetector gesture={edgeGesture}>
          <View
            accessible={false}
            collapsable={false}
            className="absolute bottom-0 left-0 z-20 w-5"
            style={{ top: insets.top + 56 }}
          />
        </GestureDetector>
      ) : null}
      <OverlayPortal>
        <View
          style={[StyleSheet.absoluteFill, { zIndex: 120, elevation: 30 }]}
          pointerEvents={open ? "auto" : "none"}
          accessibilityElementsHidden={!open}
          importantForAccessibility={open ? "yes" : "no-hide-descendants"}
          accessibilityViewIsModal={open}
          onAccessibilityEscape={close}
        >
          <Animated.View style={[StyleSheet.absoluteFill, backdropStyle]} className="bg-backdrop">
            <Pressable
              style={StyleSheet.absoluteFill}
              accessibilityRole="button"
              accessibilityLabel={gt("Hide chats")}
              onPress={close}
            />
          </Animated.View>
          <GestureDetector gesture={dismissGesture}>
            <Animated.View
              renderToHardwareTextureAndroid
              className="absolute bottom-0 left-0 top-0 border-r border-border bg-drawer"
              style={[{ width, paddingTop: insets.top, paddingLeft: insets.left }, panelStyle]}
            >
              <View className="min-h-12 flex-row items-center justify-end px-3">
                <FloatingIconButton
                  label={gt("Hide chats")}
                  symbol="sidebar.left"
                  onPress={close}
                />
              </View>
              <NavigationContext value={navigation}>
                <AdaptiveWorkspaceContext value={workspace}>
                  {props.children}
                </AdaptiveWorkspaceContext>
              </NavigationContext>
            </Animated.View>
          </GestureDetector>
        </View>
      </OverlayPortal>
    </>
  );
}
