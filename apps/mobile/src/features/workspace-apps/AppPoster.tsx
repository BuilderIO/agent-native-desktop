import { Image } from "expo-image";
import { useEffect, useState, useSyncExternalStore } from "react";
import { Animated, View } from "react-native";

import { AppGlyph } from "./AppGlyph";
import { workspaceAppSnapshots } from "./warmRuntime";

// The page paints a beat after its load event; keep the poster up through it, then fade.
const SETTLE_MS = 220;
const FADE_MS = 160;

/** The picture saved for an app, re-read whenever the cache changes. */
export function useAppSnapshot(baseUrl: string) {
  return useSyncExternalStore(workspaceAppSnapshots.subscribe, () =>
    workspaceAppSnapshots.get(baseUrl),
  );
}

/**
 * Covers the app panel until its live page is ready: the app's last screen when there is one,
 * otherwise a plain surface with the app's icon. Never text, never a spinner.
 */
export function AppPoster(props: {
  readonly uri: string | null;
  readonly icon: string | undefined;
  /** True once the live page has loaded. */
  readonly ready: boolean;
}) {
  const [opacity] = useState(() => new Animated.Value(1));
  const [gone, setGone] = useState(false);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- fades the poster out once the live page behind it has painted
  useEffect(() => {
    if (!props.ready) return;
    const timer = setTimeout(
      () =>
        Animated.timing(opacity, { toValue: 0, duration: FADE_MS, useNativeDriver: true }).start(
          ({ finished }) => {
            if (finished) setGone(true);
          },
        ),
      SETTLE_MS,
    );
    return () => clearTimeout(timer);
  }, [props.ready, opacity]);
  if (gone) return null;
  return (
    <Animated.View
      pointerEvents="none"
      className="absolute inset-0 items-center justify-center bg-sheet-solid"
      style={{ opacity }}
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
        <View className="opacity-60">
          <AppGlyph icon={props.icon} size={40} />
        </View>
      )}
    </Animated.View>
  );
}
