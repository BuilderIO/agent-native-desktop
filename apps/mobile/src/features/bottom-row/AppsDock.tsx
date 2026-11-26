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
import { AppGlyph } from "../workspace-apps/AppGlyph";
import { allApps, type CatalogApp } from "../workspace-apps/mobileApps";
import {
  pinnedAppsStore,
  useOpenAppIds,
  usePinnedAppIds,
  usePinnedApps,
} from "../workspace-apps/pinnedAppsStore";

const SPRING = {
  damping: 24,
  stiffness: 280,
  mass: 0.9,
  reduceMotion: ReduceMotion.System,
} as const;

function pairColumns(
  apps: ReadonlyArray<CatalogApp>,
): ReadonlyArray<readonly [CatalogApp, CatalogApp?]> {
  const columns: Array<readonly [CatalogApp, CatalogApp?]> = [];
  for (let i = 0; i < apps.length; i += 2) {
    columns.push([apps[i]!, apps[i + 1]]);
  }
  return columns;
}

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
            accessibilityLabel={gt("Previous app")}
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
          accessibilityLabel={gt("Open app switcher")}
          onPress={() => {
            void Haptics.selectionAsync().catch(() => {});
            props.onOpenSwitcher();
          }}
          className="h-9 max-w-28 flex-row items-center gap-1.5 rounded-full px-1.5 active:opacity-70"
        >
          <AppGlyph icon={props.icon} size={14} variant="badge" badgeSize={24} />
          <Text className="shrink text-xs font-t3-bold text-foreground" numberOfLines={1}>
            {props.appName}
          </Text>
        </Pressable>

        {props.canCycle ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={gt("Next app")}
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
 * and expands into a horizontally scrollable 2-row grid of all ready apps when expanded.
 */
export function WideAppsDock(props: {
  readonly expanded: boolean;
  readonly activeAppId: string | null;
  readonly height: number;
  readonly onToggleExpand: () => void;
  readonly onSelectApp: (app: CatalogApp) => void;
}) {
  const gt = useGT();
  const pinned = usePinnedApps();
  const pinnedIds = usePinnedAppIds();
  const openIds = useOpenAppIds();

  if (!props.expanded) {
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
              style={{ width: 40, height: 40 }}
            >
              <AppGlyph icon={app.icon} size={18} />
              {isOpen && !active ? (
                <View className="absolute bottom-1 size-1 rounded-full bg-primary" />
              ) : null}
            </Pressable>
          );
        })}
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={gt("Show all apps")}
          accessibilityState={{ expanded: false }}
          hitSlop={4}
          onPress={() => {
            void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
            props.onToggleExpand();
          }}
          className="items-center justify-center rounded-full active:opacity-70"
          style={{ width: 38, height: 40 }}
        >
          <SymbolView
            name="square.grid.2x2"
            size={17}
            tintColorClassName="accent-icon"
            type="monochrome"
          />
        </Pressable>
      </GlassSurface>
    );
  }

  const columns = pairColumns(allApps.filter((app) => app.ready));
  return (
    <Animated.View
      entering={FadeInDown.springify().damping(24).stiffness(280).reduceMotion(ReduceMotion.System)}
      className="min-w-0 flex-1"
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
          paddingVertical: 8,
          paddingHorizontal: 10,
          flexDirection: "row",
          alignItems: "center",
          gap: 8,
        }}
      >
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          className="min-w-0 flex-1"
          contentContainerStyle={{ gap: 8, paddingRight: 4 }}
        >
          {columns.map((column) => (
            <View key={column[0].app} className="gap-1.5">
              {column.map((app) =>
                app ? (
                  <Pressable
                    key={app.app}
                    accessibilityRole="button"
                    accessibilityLabel={gt("Open {name}", { name: app.name })}
                    accessibilityHint={
                      pinnedIds.includes(app.app)
                        ? gt("Long press to unpin")
                        : gt("Long press to pin")
                    }
                    accessibilityState={{ selected: props.activeAppId === app.app }}
                    onPress={() => {
                      void Haptics.selectionAsync().catch(() => {});
                      props.onSelectApp(app);
                    }}
                    onLongPress={() => {
                      void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium).catch(() => {});
                      pinnedAppsStore.togglePin(app.app);
                    }}
                    className={cn(
                      "h-10 w-28 flex-row items-center gap-2 rounded-xl px-2.5 active:opacity-70",
                      props.activeAppId === app.app ? "bg-primary/15" : "bg-subtle/70",
                    )}
                  >
                    <AppGlyph icon={app.icon} size={15} variant="badge" badgeSize={24} />
                    <Text
                      className="min-w-0 flex-1 text-xs font-t3-medium text-foreground"
                      numberOfLines={1}
                    >
                      {app.name}
                    </Text>
                    {pinnedIds.includes(app.app) ? (
                      <SymbolView
                        name="pin"
                        size={10}
                        tintColorClassName="accent-primary"
                        type="monochrome"
                      />
                    ) : null}
                  </Pressable>
                ) : (
                  <View key="empty" className="h-10 w-28" />
                ),
              )}
            </View>
          ))}
        </ScrollView>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={gt("Collapse all apps")}
          accessibilityState={{ expanded: true }}
          hitSlop={4}
          onPress={() => {
            void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
            props.onToggleExpand();
          }}
          className="size-9 items-center justify-center rounded-full bg-subtle active:opacity-70"
        >
          <SymbolView name="xmark" size={14} tintColorClassName="accent-icon" type="monochrome" />
        </Pressable>
      </GlassSurface>
    </Animated.View>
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
  const pinned = usePinnedApps();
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
            accessibilityLabel={gt("All apps")}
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
      accessibilityLabel={props.expanded ? gt("Hide pinned apps") : gt("Show pinned apps")}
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
