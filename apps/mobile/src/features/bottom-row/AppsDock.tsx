import * as Haptics from "expo-haptics";
import { Pressable, ScrollView, View } from "react-native";
import { GestureDetector, usePanGesture } from "react-native-gesture-handler";
import Animated, {
  FadeInDown,
  FadeOutDown,
  ReduceMotion,
  runOnJS,
  useAnimatedStyle,
  useDerivedValue,
  withSpring,
} from "react-native-reanimated";
import { T, useGT } from "gt-react-native";

import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { GlassSurface } from "../../components/ui/GlassSurface";
import { cn } from "../../lib/cn";
import { pinnedDockScrollLayout } from "./appsDockLayout";
import { useAiBrowserFlags } from "../browser/local/useAiBrowserFlags";
import { AppGlyph } from "../workspace-apps/AppGlyph";
import { visibleLauncherApps, type CatalogApp } from "../workspace-apps/mobileApps";
import { useOpenAppIds, usePinnedApps } from "../workspace-apps/pinnedAppsStore";

const SPRING = {
  damping: 24,
  stiffness: 280,
  mass: 0.9,
  reduceMotion: ReduceMotion.System,
} as const;

/**
 * Safari-style Liquid Glass app scrubber capsule beside the contextual prompt bar when an app is
 * open: tap or swipe the capsule to switch warm apps without colliding with WebView gestures.
 */
export function AppScrubberPill(props: {
  readonly appName: string;
  readonly icon?: string;
  readonly height: number;
  readonly canCycle: boolean;
  readonly onCycle: (delta: -1 | 1) => void;
  readonly onOpenSwitcher: () => void;
}) {
  const gt = useGT();
  const swipeGesture = usePanGesture({
    enabled: props.canCycle,
    activeOffsetX: [-14, 14],
    failOffsetY: [-14, 14],
    onDeactivate: (event) => {
      if (event.canceled) return;
      if (event.translationX < -28 || event.velocityX < -350) {
        runOnJS(props.onCycle)(1);
      } else if (event.translationX > 28 || event.velocityX > 350) {
        runOnJS(props.onCycle)(-1);
      }
    },
  });

  return (
    <GestureDetector gesture={swipeGesture}>
      <GlassSurface
        chrome="none"
        className="border border-composer-border"
        glassEffectStyle="regular"
        tintColor="transparent"
        fallbackClassName="border border-composer-border bg-composer-surface"
        style={{
          height: props.height,
          borderRadius: props.height / 2,
          borderCurve: "continuous",
          flexDirection: "row",
          alignItems: "center",
          paddingHorizontal: props.canCycle ? 4 : 10,
          gap: 2,
        }}
      >
        {props.canCycle ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={gt`Previous app`}
            hitSlop={4}
            onPress={() => {
              void Haptics.selectionAsync().catch(() => {});
              props.onCycle(-1);
            }}
            className="size-8 items-center justify-center rounded-full active:opacity-70"
          >
            <SymbolView
              name="chevron.left"
              size={12}
              tintColorClassName="accent-icon-muted"
              type="monochrome"
            />
          </Pressable>
        ) : null}

        <Pressable
          accessibilityRole="button"
          accessibilityLabel={gt`Open app switcher`}
          onPress={() => {
            void Haptics.selectionAsync().catch(() => {});
            props.onOpenSwitcher();
          }}
          className="h-9 max-w-32 flex-row items-center gap-1.5 rounded-full px-1.5 active:opacity-70"
        >
          <AppGlyph icon={props.icon} size={14} variant="badge" badgeSize={24} />
          <Text className="shrink text-xs font-t3-bold text-foreground" numberOfLines={1}>
            {props.appName}
          </Text>
          <SymbolView
            name="square.grid.2x2"
            size={11}
            tintColorClassName="accent-icon-muted"
            type="monochrome"
          />
        </Pressable>

        {props.canCycle ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={gt`Next app`}
            hitSlop={4}
            onPress={() => {
              void Haptics.selectionAsync().catch(() => {});
              props.onCycle(1);
            }}
            className="size-8 items-center justify-center rounded-full active:opacity-70"
          >
            <SymbolView
              name="chevron.right"
              size={12}
              tintColorClassName="accent-icon-muted"
              type="monochrome"
            />
          </Pressable>
        ) : null}
      </GlassSurface>
    </GestureDetector>
  );
}

/**
 * Unfolded Duo / wide dock: shows pinned apps in a compact capsule beside the prompt bar,
 * with a shortcut to the same library as the phone grid button.
 */
export function WideAppsDock(props: {
  readonly activeAppId: string | null;
  readonly height: number;
  readonly onOpenAllApps: () => void;
  readonly onSelectApp: (app: CatalogApp) => void;
}) {
  const gt = useGT();
  const allPinned = usePinnedApps();
  const { enabled: browserEnabled } = useAiBrowserFlags();
  const pinned = visibleLauncherApps(allPinned, { browserEnabled });
  const openIds = useOpenAppIds();
  const buttonSize = Math.min(44, Math.max(36, props.height - 10));

  return (
    <GlassSurface
      chrome="none"
      className="border border-composer-border"
      glassEffectStyle="regular"
      tintColor="transparent"
      fallbackClassName="border border-composer-border bg-composer-surface"
      style={{
        height: props.height,
        borderRadius: props.height / 2,
        borderCurve: "continuous",
        flexDirection: "row",
        alignItems: "center",
        paddingHorizontal: 6,
        gap: 2,
      }}
    >
      <ScrollView
        {...pinnedDockScrollLayout(pinned.length, buttonSize)}
        contentContainerStyle={{ alignItems: "center" }}
      >
        {pinned.map((app) => {
          const active = props.activeAppId === app.app;
          const isOpen = openIds.includes(app.app);
          return (
            <Pressable
              key={app.app}
              accessibilityRole="button"
              accessibilityLabel={app.name}
              accessibilityState={{ selected: active }}
              hitSlop={4}
              onPress={() => {
                void Haptics.selectionAsync().catch(() => {});
                props.onSelectApp(app);
              }}
              className={cn(
                "items-center justify-center rounded-full active:opacity-70",
                active && "bg-primary/15",
              )}
              style={{ width: buttonSize, height: buttonSize, flexShrink: 0 }}
            >
              <AppGlyph icon={app.icon} size={buttonSize - 8} />
              {isOpen && !active ? (
                <View className="absolute bottom-0 size-1 rounded-full bg-primary" />
              ) : null}
            </Pressable>
          );
        })}
      </ScrollView>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={gt`Show all apps`}
        hitSlop={4}
        onPress={() => {
          void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
          props.onOpenAllApps();
        }}
        className={cn("items-center justify-center rounded-full active:opacity-70")}
        style={{ width: buttonSize, height: buttonSize }}
      >
        <SymbolView
          name="square.grid.2x2"
          size={21}
          tintColorClassName="accent-icon"
          type="monochrome"
        />
      </Pressable>
    </GlassSurface>
  );
}

/** Optional pinned apps tray without horizontal PanGesture/ScrollView conflict. */
export function PhonePinnedAppsTray(props: {
  readonly visible: boolean;
  readonly activeAppId: string | null;
  readonly onSelectApp: (app: CatalogApp) => void;
  readonly onOpenAllApps: () => void;
}) {
  const gt = useGT();
  const allPinned = usePinnedApps();
  const { enabled: browserEnabled } = useAiBrowserFlags();
  const pinned = visibleLauncherApps(allPinned, { browserEnabled });
  const openIds = useOpenAppIds();

  if (!props.visible) return null;

  return (
    <Animated.View
      entering={FadeInDown.duration(180)
        .springify()
        .damping(24)
        .stiffness(280)
        .reduceMotion(ReduceMotion.System)}
      exiting={FadeOutDown.duration(140).reduceMotion(ReduceMotion.System)}
      className="mb-2"
    >
      <GlassSurface
        chrome="none"
        className="border border-composer-border"
        glassEffectStyle="regular"
        tintColor="transparent"
        fallbackClassName="border border-composer-border bg-composer-surface"
        style={{
          borderRadius: 24,
          borderCurve: "continuous",
          paddingHorizontal: 6,
          paddingVertical: 5,
        }}
      >
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          contentContainerStyle={{ alignItems: "center", gap: 4 }}
        >
          {pinned.map((app) => {
            const active = props.activeAppId === app.app;
            const isOpen = openIds.includes(app.app);
            return (
              <Pressable
                key={app.app}
                accessibilityRole="tab"
                accessibilityLabel={app.name}
                accessibilityState={{ selected: active }}
                onPress={() => {
                  void Haptics.selectionAsync().catch(() => {});
                  props.onSelectApp(app);
                }}
                className={cn(
                  "h-9 flex-row items-center gap-1.5 rounded-full px-3 active:opacity-70",
                  active ? "bg-primary/15" : "bg-transparent",
                )}
              >
                <AppGlyph icon={app.icon} size={14} variant="badge" badgeSize={22} />
                <Text
                  className={cn(
                    "text-xs font-t3-medium",
                    active ? "text-primary" : "text-foreground",
                  )}
                  numberOfLines={1}
                >
                  {app.name}
                </Text>
                {isOpen && !active ? (
                  <View className="size-1.5 rounded-full bg-primary/70" />
                ) : null}
              </Pressable>
            );
          })}
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={gt`All apps`}
            onPress={() => {
              void Haptics.selectionAsync().catch(() => {});
              props.onOpenAllApps();
            }}
            className="h-9 flex-row items-center gap-1 rounded-full bg-subtle/80 px-3 active:opacity-70"
          >
            <SymbolView
              name="square.grid.2x2"
              size={14}
              tintColorClassName="accent-icon"
              type="monochrome"
            />
            <Text className="text-xs font-t3-medium text-foreground-muted">
              <T>All</T>
            </Text>
          </Pressable>
        </ScrollView>
      </GlassSurface>
    </Animated.View>
  );
}

export function ExpandAppsArrow(props: {
  readonly expanded: boolean;
  readonly size: number;
  readonly onPress: () => void;
}) {
  const gt = useGT();
  const rotation = useDerivedValue(() => withSpring(props.expanded ? 180 : 0, SPRING));
  const iconStyle = useAnimatedStyle(() => ({
    transform: [{ rotate: `${rotation.value}deg` }],
  }));
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={props.expanded ? gt`Hide pinned apps` : gt`Show pinned apps`}
      accessibilityState={{ expanded: props.expanded }}
      hitSlop={4}
      onPress={() => {
        void Haptics.selectionAsync().catch(() => {});
        props.onPress();
      }}
      className="items-center justify-center rounded-full active:opacity-70"
      style={{ width: props.size, height: props.size }}
    >
      <Animated.View style={iconStyle}>
        <SymbolView
          name="chevron.up"
          size={16}
          tintColorClassName={props.expanded ? "accent-primary" : "accent-icon"}
          type="monochrome"
        />
      </Animated.View>
    </Pressable>
  );
}
