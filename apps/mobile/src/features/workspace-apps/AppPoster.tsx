import { Image } from "expo-image";
import { useEffect, useState, useSyncExternalStore } from "react";
import { View } from "react-native";
import Animated, {
  ReduceMotion,
  runOnJS,
  useAnimatedStyle,
  useSharedValue,
  withTiming,
} from "react-native-reanimated";

import { AppActivityIndicator } from "../../components/ui/AppActivityIndicator";
import { AppGlyph } from "./AppGlyph";
import { workspaceAppSnapshots } from "./warmRuntime";

const SETTLE_MS = 60;
const FADE_MS = 180;

/** The picture saved for an app, re-read whenever the cache changes. */
export function useAppSnapshot(baseUrl: string) {
  return useSyncExternalStore(workspaceAppSnapshots.subscribe, () =>
    workspaceAppSnapshots.get(baseUrl),
  );
}

/**
 * Covers the app panel until its live page is ready: the app's last screen when there is one,
 * otherwise a plain surface with the app's icon and a small spinner. Never text.
 */
export function AppPoster(props: {
  readonly uri: string | null;
  readonly icon: string | undefined;
  /** True once the live page has loaded and painted. */
  readonly ready: boolean;
  readonly backgroundColor?: string | null;
}) {
  const opacity = useSharedValue(1);
  const [gone, setGone] = useState(false);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- fades the poster out on the UI thread once the live page behind it has painted
  useEffect(() => {
    if (!props.ready) return;
    const timer = setTimeout(() => {
      opacity.set(
        withTiming(0, { duration: FADE_MS, reduceMotion: ReduceMotion.System }, (finished) => {
          if (finished) runOnJS(setGone)(true);
        }),
      );
    }, SETTLE_MS);
    return () => clearTimeout(timer);
  }, [props.ready, opacity]);

  const fadeStyle = useAnimatedStyle(() => ({ opacity: opacity.value }));
  if (gone) return null;

  return (
    <Animated.View
      pointerEvents="none"
      className="absolute inset-0 items-center justify-center bg-sheet-solid"
      style={[fadeStyle, props.backgroundColor ? { backgroundColor: props.backgroundColor } : null]}
    >
      {props.uri !== null ? (
        <Image
          source={{ uri: props.uri }}
          contentFit="cover"
          contentPosition="top"
          transition={0}
          style={{ position: "absolute", left: 0, top: 0, right: 0, bottom: 0 }}
        />
      ) : (
        <View className="items-center gap-4">
          <View className="opacity-75">
            <AppGlyph icon={props.icon} size={32} variant="badge" badgeSize={56} />
          </View>
          <AppActivityIndicator size="small" />
        </View>
      )}
    </Animated.View>
  );
}
