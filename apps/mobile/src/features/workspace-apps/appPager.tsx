import { useLayoutEffect, useRef, type ReactNode } from "react";
import { useWindowDimensions, View } from "react-native";
import { GestureDetector, usePanGesture } from "react-native-gesture-handler";
import Animated, {
  cancelAnimation,
  makeMutable,
  runOnJS,
  useAnimatedStyle,
  withSpring,
  type SharedValue,
} from "react-native-reanimated";

import { setCompanionMode, useCompanion } from "./companionStore";

const SPRING = { damping: 32, stiffness: 320, mass: 1, overshootClamping: true } as const;
const COMMIT_FRACTION = 0.3;
const COMMIT_VELOCITY = 600;
/** Starts inside this edge strip so swipes in the middle of the web page stay with the page. */
const RIGHT_EDGE = 24;
const LEFT_EDGE = 16;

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

/** The app page: slides off to the left as the chat page comes in. */
export function useAppPageStyle(key: string) {
  const progress = pagerProgress(key);
  const { width } = useWindowDimensions();
  return useAnimatedStyle(() => ({ transform: [{ translateX: -progress.value * width }] }));
}

const noProgress = makeMutable(0);

/** A hosted page's layer: it follows the pager while it is the shown app, and sits still otherwise. */
export function useHostedLayerStyle(key: string | null) {
  const progress = key === null ? noProgress : pagerProgress(key);
  const { width } = useWindowDimensions();
  return useAnimatedStyle(() => ({ transform: [{ translateX: -progress.value * width }] }));
}

function useChatPageStyle(key: string) {
  const progress = pagerProgress(key);
  const { width } = useWindowDimensions();
  return useAnimatedStyle(() => ({ transform: [{ translateX: (1 - progress.value) * width }] }));
}

/** Wraps what belongs to the chat page. When the chat has an app, a right swipe pulls it in. */
export function PagerChatPage(props: {
  readonly companionKey: string;
  readonly style?: object;
  readonly children: ReactNode;
}) {
  const { companionKey: key } = props;
  const progress = pagerProgress(key);
  const { width } = useWindowDimensions();
  const hasApp = useCompanion(key) !== null;
  const style = useChatPageStyle(key);
  const gesture = usePanGesture({
    enabled: hasApp,
    activeOffsetX: [-10_000, 16],
    failOffsetY: [-12, 12],
    onUpdate: (event) => {
      progress.set(Math.min(1, Math.max(0, 1 - event.translationX / width)));
    },
    onDeactivate: (event) => {
      const commit =
        !event.canceled &&
        (event.translationX > width * COMMIT_FRACTION || event.velocityX > COMMIT_VELOCITY);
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

/** Edge strips over the app: the right one pulls the chat in, the left one goes back. */
export function PagerEdgeStrips(props: {
  readonly companionKey: string;
  readonly top: number;
  readonly onBack: () => void;
}) {
  const { companionKey: key, onBack } = props;
  const progress = pagerProgress(key);
  const { width } = useWindowDimensions();
  const toChat = usePanGesture({
    activeOffsetX: [-8, 8],
    failOffsetY: [-16, 16],
    onUpdate: (event) => {
      progress.set(Math.min(1, Math.max(0, -event.translationX / width)));
    },
    onDeactivate: (event) => {
      const commit =
        !event.canceled &&
        (event.translationX < -width * COMMIT_FRACTION || event.velocityX < -COMMIT_VELOCITY);
      progress.set(withSpring(commit ? 1 : 0, SPRING));
      if (commit) runOnJS(setCompanionMode)(key, "chat");
    },
  });
  const back = usePanGesture({
    activeOffsetX: [-8, 8],
    failOffsetY: [-16, 16],
    onDeactivate: (event) => {
      const commit =
        !event.canceled &&
        (event.translationX > width * COMMIT_FRACTION || event.velocityX > COMMIT_VELOCITY);
      if (commit) runOnJS(onBack)();
    },
  });
  return (
    <>
      <GestureDetector gesture={back}>
        <View
          collapsable={false}
          style={{ position: "absolute", top: props.top, bottom: 0, left: 0, width: LEFT_EDGE }}
        />
      </GestureDetector>
      <GestureDetector gesture={toChat}>
        <View
          collapsable={false}
          style={{ position: "absolute", top: props.top, bottom: 0, right: 0, width: RIGHT_EDGE }}
        />
      </GestureDetector>
    </>
  );
}
