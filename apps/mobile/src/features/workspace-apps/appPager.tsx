import { useLayoutEffect, useRef, type ReactNode } from "react";
import { useWindowDimensions, View } from "react-native";
import { GestureDetector, usePanGesture } from "react-native-gesture-handler";
import Animated, {
  cancelAnimation,
  makeMutable,
  runOnJS,
  useAnimatedStyle,
  useSharedValue,
  withSpring,
  type SharedValue,
} from "react-native-reanimated";

import {
  pagerOffset,
  swipeActivation,
  swipeCommits,
  swipeProgress,
  transitionDirection,
  type NavMode,
} from "./appNavigation";
import { useCompanionSplit } from "./CompanionWorkspace";
import { setCompanionMode, useCompanion } from "./companionStore";

const SPRING = { damping: 32, stiffness: 320, mass: 1, overshootClamping: true } as const;
/** Starts inside this edge strip so swipes in the middle of the web page stay with the page. */
const LEFT_EDGE = 24;

const values = new Map<string, SharedValue<number>>();

/** 0 shows the app, 1 shows the chat; follows the finger while swiping. A chat with no app is 1. */
export function pagerProgress(key: string) {
  let value = values.get(key);
  if (!value) values.set(key, (value = makeMutable(1)));
  return value;
}

/** Keeps the pager on the page the store says: instant on first show, a spring after that. */
export function usePagerSync(key: string, chatShowing: boolean) {
  const progress = pagerProgress(key);
  const first = useRef(true);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- drives the native pager animation from the app/chat view
  useLayoutEffect(() => {
    const target = chatShowing ? 1 : 0;
    if (first.current) progress.set(target);
    else progress.set(withSpring(target, SPRING));
    first.current = false;
  }, [chatShowing, progress]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a chat without its app sits on the chat page
  useLayoutEffect(
    () => () => {
      cancelAnimation(progress);
      progress.set(1);
    },
    [progress],
  );
}

/** The app page slides right as the chat comes in from the left. */
export function useAppPageStyle(key: string) {
  const split = useCompanionSplit();
  const progress = pagerProgress(key);
  const { width } = useWindowDimensions();
  return useAnimatedStyle(() => ({
    transform: [{ translateX: split ? 0 : pagerOffset("app", progress.value, width) }],
  }));
}

const noProgress = makeMutable(0);

/** A hosted page's layer: it follows the pager while it is the shown app, and sits still otherwise. */
export function useHostedLayerStyle(key: string | null, split = false) {
  const progress = key === null ? noProgress : pagerProgress(key);
  const { width } = useWindowDimensions();
  return useAnimatedStyle(() => ({
    transform: [{ translateX: split ? 0 : pagerOffset("app", progress.value, width) }],
  }));
}

function useChatPageStyle(key: string) {
  const split = useCompanionSplit();
  const progress = pagerProgress(key);
  const { width } = useWindowDimensions();
  return useAnimatedStyle(() => ({
    transform: [{ translateX: split ? 0 : pagerOffset("chat", progress.value, width) }],
  }));
}

/** Wraps what belongs to the chat page. When the chat has an app, a left swipe pulls it in. */
export function PagerChatPage(props: {
  readonly companionKey: string;
  readonly style?: object;
  readonly children: ReactNode;
}) {
  const { companionKey: key } = props;
  const progress = pagerProgress(key);
  const { width } = useWindowDimensions();
  const hasApp = useCompanion(key) !== null;
  const split = useCompanionSplit();
  const style = useChatPageStyle(key);
  const gesture = usePanGesture({
    enabled: hasApp && !split,
    activeOffsetX: swipeActivation("chat", 16),
    failOffsetY: [-12, 12],
    onUpdate: (event) => {
      progress.set(swipeProgress("chat", event.translationX, width));
    },
    onDeactivate: (event) => {
      const commit = swipeCommits(
        "chat",
        event.translationX,
        event.velocityX,
        width,
        event.canceled,
      );
      progress.set(withSpring(commit ? 0 : 1, SPRING));
      if (commit) runOnJS(setCompanionMode)(key, "app");
    },
  });
  return (
    <GestureDetector gesture={gesture}>
      <Animated.View collapsable={false} style={[{ flex: 1 }, props.style, style]}>
        {props.children}
      </Animated.View>
    </GestureDetector>
  );
}

/** The chat page's overlay layer: moves with the page, and lets touches through where it is empty. */
export function PagerChatOverlay(props: {
  readonly companionKey: string;
  readonly children: ReactNode;
}) {
  const style = useChatPageStyle(props.companionKey);
  return (
    <Animated.View
      pointerEvents="box-none"
      style={[{ position: "absolute", top: 0, right: 0, bottom: 0, left: 0, zIndex: 20 }, style]}
    >
      {props.children}
    </Animated.View>
  );
}

/** Only the app's left edge pulls in chat; the middle and right edge stay with the web page. */
export function PagerEdgeStrips(props: { readonly companionKey: string; readonly top: number }) {
  const { companionKey: key } = props;
  const progress = pagerProgress(key);
  const { width } = useWindowDimensions();
  const toChat = usePanGesture({
    activeOffsetX: swipeActivation("app", 8),
    failOffsetY: [-16, 16],
    onUpdate: (event) => {
      progress.set(swipeProgress("app", event.translationX, width));
    },
    onDeactivate: (event) => {
      const commit = swipeCommits(
        "app",
        event.translationX,
        event.velocityX,
        width,
        event.canceled,
      );
      progress.set(withSpring(commit ? 1 : 0, SPRING));
      if (commit) runOnJS(setCompanionMode)(key, "chat");
    },
  });
  return (
    <GestureDetector gesture={toChat}>
      <View
        collapsable={false}
        style={{ position: "absolute", top: props.top, bottom: 0, left: 0, width: LEFT_EDGE }}
      />
    </GestureDetector>
  );
}

/** Native tab changes bypass the companion pager; give their incoming content the same side. */
export function useTabPageStyle(tab: string, mode: NavMode | null, enabled: boolean) {
  const previous = useRef({ tab, mode });
  const offset = useSharedValue(0);
  const { width } = useWindowDimensions();
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- animates native tab selection, which does not pass through the companion pager
  useLayoutEffect(() => {
    const from = previous.current;
    previous.current = { tab, mode };
    if (from.tab === tab) return;
    cancelAnimation(offset);
    const side =
      enabled && from.mode !== null && mode !== null ? transitionDirection(from.mode, mode) : 0;
    offset.set(side * width);
    if (side !== 0) offset.set(withSpring(0, SPRING));
  }, [tab, mode, enabled, width, offset]);
  return useAnimatedStyle(() => ({ transform: [{ translateX: offset.value }] }));
}
