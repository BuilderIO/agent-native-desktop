import { useEffect, useState, type ReactNode } from "react";
import { View } from "react-native";
import Animated, { FadeOut } from "react-native-reanimated";

import { useStableCallback } from "../../lib/useStableCallback";
import { AppArtwork } from "./AppArtwork";
import { NavigationLoadingStrip } from "./NavigationLoadingStrip";

/** Cover WebKit's initial empty document. Later in-page navigation keeps the current page visible. */
export function EditorLaunch({
  id,
  onTimeout,
  children,
}: {
  readonly id: string;
  readonly onTimeout?: () => void;
  readonly children?: (ready: () => void) => ReactNode;
}) {
  const [loaded, setLoaded] = useState(false);
  const fail = useStableCallback(() => onTimeout?.());
  const waiting = !loaded && !!onTimeout;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Give a stalled first navigation the same retry action as a network error.
  useEffect(() => {
    if (!waiting) return;
    const timeout = setTimeout(fail, 30000);
    return () => clearTimeout(timeout);
  }, [waiting, fail]);

  return (
    <View className="flex-1 bg-screen">
      {children?.(() => setLoaded(true))}
      {!loaded ? (
        <Animated.View
          exiting={FadeOut.duration(160)}
          className="absolute inset-0 items-center justify-center bg-screen"
        >
          <AppArtwork id={id} size={56} />
        </Animated.View>
      ) : null}
      <NavigationLoadingStrip loading={!loaded} />
    </View>
  );
}
