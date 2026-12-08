import { useLayoutEffect, useRef, type ReactNode } from "react";
import { useWindowDimensions, View } from "react-native";
import * as Haptics from "expo-haptics";
import { GestureDetector, usePanGesture } from "react-native-gesture-handler";
import Animated, {
  ReduceMotion,
  cancelAnimation,
  makeMutable,
  runOnJS,
  useAnimatedStyle,
  withSpring,
  type SharedValue,
} from "react-native-reanimated";

import { pagerOffset, swipeActivation, swipeCommits, swipeProgress } from "./appNavigation";
import { useCompanionHost, useCompanionSplit } from "./CompanionWorkspace";
import { setCompanionMode, showCompanion, useCompanion } from "./companionStore";
import { openAppsStore, useOpenAppIds } from "./pinnedAppsStore";
import { findCatalogApp } from "./mobileApps";
import { appViewPool } from "./warmRuntime";

const SPRING = {
  damping: 32,
  stiffness: 320,
  mass: 1,
  overshootClamping: true,
  reduceMotion: ReduceMotion.System,
} as const;
/** Narrow edge strip so swipes inside the web page stay with the page; bottom scrubber handles app cycling. */
const LEFT_EDGE = 14;
const RIGHT_EDGE = 14;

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
  const host = useCompanionHost();
  const stationary = split !== null || host.portraitDrawerActive;
  const progress = pagerProgress(key);
  const { width } = useWindowDimensions();
  return useAnimatedStyle(() => ({
    transform: [{ translateX: stationary ? 0 : pagerOffset("app", progress.value, width) }],
  }));
}

const noProgress = makeMutable(0);

/** A hosted page's layer: follows the pager while shown, and parks off-screen while hidden so WKWebView does not suspend rAF/paint during preloading. */
export function useHostedLayerStyle(key: string | null, split = false) {
  const progress = key === null ? noProgress : pagerProgress(key);
  const { width } = useWindowDimensions();
  const hidden = key === null;
  return useAnimatedStyle(() => ({
    transform: [
      {
        translateX: hidden
          ? -(width > 0 ? width * 2 : 2000)
          : split
            ? 0
            : pagerOffset("app", progress.value, width),
      },
    ],
  }));
}

function useChatPageStyle(key: string) {
  const split = useCompanionSplit();
  const host = useCompanionHost();
  const stationary = split !== null || host.portraitDrawerActive;
  const progress = pagerProgress(key);
  const { width } = useWindowDimensions();
  return useAnimatedStyle(() => ({
    transform: [{ translateX: stationary ? 0 : pagerOffset("chat", progress.value, width) }],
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
  const host = useCompanionHost();
  const style = useChatPageStyle(key);
  const gesture = usePanGesture({
    enabled: hasApp && !split && !host.portraitDrawerActive,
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

/** Only the app's edges pull in chat (left) or cycle open apps (right); the middle stays with the web page. */
export function PagerEdgeStrips(props: {
  readonly companionKey: string;
  readonly baseUrl?: string;
  readonly top: number;
}) {
  const { companionKey: key } = props;
  const progress = pagerProgress(key);
  const { width } = useWindowDimensions();
  const openIds = useOpenAppIds();
  const currentApp = props.baseUrl ? findCatalogApp(props.baseUrl) : undefined;
  const canCycleApps = currentApp !== undefined && openIds.length > 1;

  const commitToChat = () => {
    void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
    setCompanionMode(key, "chat");
  };

  const switchToNextOpenApp = () => {
    if (!currentApp) return;
    const next = openAppsStore.adjacentApp(currentApp.app, 1);
    if (!next) return;
    void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
    appViewPool.prepare(next.baseUrl);
    showCompanion(key, { ...next, url: next.baseUrl });
  };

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
      if (commit) runOnJS(commitToChat)();
    },
  });

  const toNextApp = usePanGesture({
    enabled: canCycleApps,
    activeOffsetX: [-8, 10_000],
    failOffsetY: [-16, 16],
    onDeactivate: (event) => {
      const commit =
        !event.canceled && (event.translationX < -width * 0.22 || event.velocityX < -500);
      if (commit) runOnJS(switchToNextOpenApp)();
    },
  });

  return (
    <>
      <GestureDetector gesture={toChat}>
        <View
          collapsable={false}
          style={{ position: "absolute", top: props.top, bottom: 0, left: 0, width: LEFT_EDGE }}
        />
      </GestureDetector>
      {canCycleApps ? (
        <GestureDetector gesture={toNextApp}>
          <View
            collapsable={false}
            style={{ position: "absolute", top: props.top, bottom: 0, right: 0, width: RIGHT_EDGE }}
          />
        </GestureDetector>
      ) : null}
    </>
  );
}
