import { useEffect, useState } from "react";
import { PixelRatio } from "react-native";
import Animated, {
  Easing,
  ReduceMotion,
  useAnimatedReaction,
  useAnimatedStyle,
  useReducedMotion,
  useSharedValue,
  withDelay,
  withTiming,
} from "react-native-reanimated";

import { MOBILE_MOTION } from "../../lib/designTokens";
import {
  createNavigationProgress,
  FADE_MS,
  FILL_MS,
  type NavigationProgressPhase,
} from "./navigationProgress";

export function NavigationLoadingStrip({ loading }: { readonly loading: boolean }) {
  const phase = useSharedValue<NavigationProgressPhase>("hidden");
  const progress = useSharedValue(0);
  const opacity = useSharedValue(0);
  const reducedMotion = useReducedMotion();
  const [controller] = useState(() => createNavigationProgress((next) => phase.set(next)));

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- starts and settles the indicator timers as native navigation changes
  useEffect(() => controller.setLoading(loading), [controller, loading]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- cancels pending timers when the hosted page leaves the screen
  useEffect(() => () => controller.reset(), [controller]);

  useAnimatedReaction(
    () => phase.get(),
    (current, previous) => {
      if (current === "hidden") {
        opacity.set(0);
        progress.set(0);
      } else if (current === "loading") {
        opacity.set(withTiming(1, { duration: MOBILE_MOTION.adjust }));
        if (reducedMotion) {
          progress.set(1);
        } else {
          if (previous === "hidden") progress.set(0.1);
          progress.set(
            withTiming(Math.max(0.92, progress.get()), {
              duration: 3600,
              easing: Easing.out(Easing.exp),
            }),
          );
        }
      } else {
        progress.set(withTiming(1, { duration: FILL_MS, easing: Easing.out(Easing.cubic) }));
        opacity.set(withDelay(FILL_MS, withTiming(0, { duration: FADE_MS }), ReduceMotion.System));
      }
    },
  );

  const animatedStyle = useAnimatedStyle(() => ({
    opacity: opacity.get(),
    transform: [{ scaleX: progress.get() }],
  }));

  return (
    <Animated.View
      pointerEvents="none"
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      className="absolute inset-x-0 top-0 z-10 bg-foreground/35"
      style={[{ height: 2 / PixelRatio.get(), transformOrigin: "left center" }, animatedStyle]}
    />
  );
}
