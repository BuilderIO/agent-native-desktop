import * as Haptics from "expo-haptics";
import { Pressable, ScrollView, View } from "react-native";
import { GestureDetector, usePanGesture } from "react-native-gesture-handler";
import Animated, {
  FadeInDown,
  FadeOutDown,
  runOnJS,
  useAnimatedStyle,
  useDerivedValue,
  withSpring,
} from "react-native-reanimated";

import { AppText as Text } from "../../components/ui/AppText";
import { SymbolView } from "../../components/ui/AppSymbol";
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
import { T, useGT } from "gt-react-native";

const SPRING = { damping: 24, stiffness: 280, mass: 0.9 } as const;

/** Splits an array into columns of 2 items for the wide horizontally-scrollable 2-row grid. */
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
 * Unfolded Duo / wide dock: shows pinned apps in a compact capsule beside the prompt bar,
 * and expands into a horizontally scrollable 2-row grid of all apps when expanded.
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

  const columns = pairColumns(allApps);
  return (
    <Animated.View
      entering={FadeInDown.springify().damping(24).stiffness(280)}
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
          contentContainerStyle={{ gap: 8, paddingHorizontal: 2 }}
          className="min-w-0 flex-1"
        >
          {columns.map(([top, bottom]) => (
            <View key={top.app} className="gap-1.5">
              {[top, bottom].map((app) =>
                app ? (
                  <Pressable
                    key={app.app}
                    accessibilityRole="button"
                    accessibilityLabel={
                      app.ready
                        ? gt("Open {name}", { name: app.name })
                        : gt("{name}, coming soon", { name: app.name })
                    }
                    accessibilityHint={
                      pinnedIds.includes(app.app)
                        ? gt("Long press to unpin")
                        : gt("Long press to pin")
                    }
                    accessibilityState={{
                      disabled: !app.ready,
                      selected: props.activeAppId === app.app,
                    }}
                    disabled={!app.ready}
                    onPress={() => {
                      void Haptics.selectionAsync().catch(() => {});
                      props.onSelectApp(app);
                    }}
                    onLongPress={() => {
                      if (!app.ready) return;
                      void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium).catch(() => {});
                      pinnedAppsStore.togglePin(app.app);
                    }}
                    className={cn(
                      "h-10 w-28 flex-row items-center gap-2 rounded-xl px-2.5 active:opacity-70",
                      props.activeAppId === app.app ? "bg-primary/15" : "bg-subtle/70",
                      !app.ready && "opacity-45",
                    )}
                  >
                    <AppGlyph icon={app.icon} size={17} />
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

/**
 * Normal-width phone: revealed pinned apps tab strip above the bottom bar.
 * Supports tapping any pinned app tab to switch instantly, and horizontal swipe to cycle open apps.
 */
export function PhonePinnedAppsTray(props: {
  readonly visible: boolean;
  readonly activeAppId: string | null;
  readonly onSelectApp: (app: CatalogApp) => void;
  readonly onOpenAllApps: () => void;
  readonly onCycleOpenApp: (delta: -1 | 1) => void;
}) {
  const gt = useGT();
  const pinned = usePinnedApps();
  const openIds = useOpenAppIds();

  const swipeGesture = usePanGesture({
    enabled: props.visible && openIds.length > 1,
    activeOffsetX: [-16, 16],
    failOffsetY: [-12, 12],
    onDeactivate: (event) => {
      if (event.canceled) return;
      if (event.translationX < -36 || event.velocityX < -400) {
        runOnJS(props.onCycleOpenApp)(1);
      } else if (event.translationX > 36 || event.velocityX > 400) {
        runOnJS(props.onCycleOpenApp)(-1);
      }
    },
  });

  if (!props.visible) return null;

  return (
    <Animated.View
      entering={FadeInDown.duration(180).springify().damping(24).stiffness(280)}
      exiting={FadeOutDown.duration(140)}
      className="mb-2"
    >
      <GestureDetector gesture={swipeGesture}>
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
                  <AppGlyph icon={app.icon} size={15} />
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
      </GestureDetector>
    </Animated.View>
  );
}

/** Animated expand arrow for the normal-width phone bottom bar. */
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
