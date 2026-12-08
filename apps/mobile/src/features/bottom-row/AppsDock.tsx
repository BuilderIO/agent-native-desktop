import { BlurView } from "expo-blur";
import { usePreviewAppSettings } from "../workspace-apps/usePreviewAppSettings";
import * as Haptics from "expo-haptics";
import { Platform, Pressable, ScrollView, StyleSheet, View } from "react-native";
import { GestureDetector, usePanGesture } from "react-native-gesture-handler";
import Animated, {
  FadeIn,
  FadeInDown,
  FadeOut,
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
import { Chip } from "../../components/ui/Chip";
import { CreateAppComingSoonRow } from "../workspace-apps/AppsHomeSection";
import { GlassSurface } from "../../components/ui/GlassSurface";
import { Menu } from "../../components/ui/Menu";
import { cn } from "../../lib/cn";
import { pinnedDockScrollLayout } from "./appsDockLayout";
import { useAppearancePreferences } from "../settings/appearance/AppearancePreferencesProvider";
import { AppGlyph } from "../workspace-apps/AppGlyph";
import {
  splitPinnedWorkspaceApps,
  useWorkspaceAppGroups,
  withoutLocalBrowser,
  type CatalogApp,
} from "../workspace-apps/mobileApps";
import {
  openAppsStore,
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
 * height-locked to the prompt bar and paired with `WideAppsPopover` when expanded.
 */
export function WideAppsDock(props: {
  readonly expanded: boolean;
  readonly activeAppId: string | null;
  readonly height: number;
  readonly onToggleExpand: () => void;
  readonly onSelectApp: (app: CatalogApp) => void;
}) {
  const gt = useGT();
  const allPinned = usePinnedApps();
  const { showPreviewApps } = usePreviewAppSettings();
  const pinned = withoutLocalBrowser(allPinned).filter((app) => showPreviewApps || !app.preview);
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
              <AppGlyph icon={app.icon} size={18} />
              {isOpen && !active ? (
                <View className="absolute bottom-1 size-1 rounded-full bg-primary" />
              ) : null}
            </Pressable>
          );
        })}
      </ScrollView>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={props.expanded ? gt("Hide all apps") : gt("Show all apps")}
        accessibilityState={{ expanded: props.expanded, selected: props.expanded }}
        hitSlop={4}
        onPress={() => {
          void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
          props.onToggleExpand();
        }}
        className={cn(
          "items-center justify-center rounded-full active:opacity-70",
          props.expanded && "bg-primary/15",
        )}
        style={{ width: buttonSize, height: buttonSize }}
      >
        <SymbolView
          name="square.grid.2x2"
          size={17}
          tintColorClassName={props.expanded ? "accent-primary" : "accent-icon"}
          type="monochrome"
        />
      </Pressable>
    </GlassSurface>
  );
}

export function AppsPopoverBackdrop(props: { readonly onDismiss: () => void }) {
  const gt = useGT();
  const { themeAppearance } = useAppearancePreferences();
  const isDark = themeAppearance === "dark";

  return (
    <Animated.View
      entering={FadeIn.duration(160).reduceMotion(ReduceMotion.System)}
      exiting={FadeOut.duration(130).reduceMotion(ReduceMotion.System)}
      style={StyleSheet.absoluteFill}
    >
      {Platform.OS === "ios" ? (
        <BlurView
          pointerEvents="none"
          intensity={28}
          tint={isDark ? "dark" : "light"}
          style={StyleSheet.absoluteFill}
        />
      ) : null}
      <View
        pointerEvents="none"
        style={[
          StyleSheet.absoluteFill,
          { backgroundColor: isDark ? "rgba(0, 0, 0, 0.28)" : "rgba(0, 0, 0, 0.12)" },
        ]}
      />
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={gt("Dismiss apps")}
        onPress={props.onDismiss}
        style={StyleSheet.absoluteFill}
      />
    </Animated.View>
  );
}

/**
 * Floating Liquid Glass app launcher card anchored directly above `WideAppsDock`:
 * symmetrical 4-column squircle grid with native long-press pin/close menus.
 */
export function WideAppsPopover(props: {
  readonly activeAppId: string | null;
  readonly maxWidth: number;
  readonly maxHeight?: number;
  readonly onSelectApp: (app: CatalogApp) => void;
  readonly onConnectWorkspace?: () => void;
  readonly onOpenSettings?: () => void;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const { themeAppearance } = useAppearancePreferences();
  const isDark = themeAppearance === "dark";
  const pinnedIds = usePinnedAppIds();
  const openIds = useOpenAppIds();
  const rawGroups = useWorkspaceAppGroups();
  const { showPreviewApps } = usePreviewAppSettings();
  const groups = rawGroups
    .map((group) => ({
      ...group,
      apps: withoutLocalBrowser(group.apps).filter((app) => showPreviewApps || !app.preview),
    }))
    .filter((group) => group.apps.length > 0);
  const { pinnedApps, groups: unpinnedGroups } = splitPinnedWorkspaceApps(groups, pinnedIds);
  const showGroupHeaders = groups.length > 1;
  const design = rawGroups.flatMap((group) => group.apps).find((app) => app.app === "design");
  const appSections = [
    ...(pinnedApps.length > 0
      ? [{ key: "pinned", title: gt("Pinned"), showTitle: true, apps: pinnedApps }]
      : []),
    ...unpinnedGroups.map((group) => ({
      key: group.workspaceId,
      title: group.workspaceName,
      showTitle: showGroupHeaders,
      apps: group.apps,
    })),
  ];

  return (
    <Animated.View
      entering={FadeInDown.duration(180)
        .springify()
        .damping(24)
        .stiffness(300)
        .reduceMotion(ReduceMotion.System)}
      exiting={FadeOutDown.duration(130).reduceMotion(ReduceMotion.System)}
      style={{ width: Math.min(416, props.maxWidth), alignSelf: "flex-end" }}
      className="mb-2.5"
    >
      <GlassSurface
        chrome="none"
        className="border border-composer-border bg-sheet-solid shadow-xl shadow-adaptive-black-a10-a25"
        glassEffectStyle="regular"
        tintColor={isDark ? "rgba(24, 24, 28, 0.56)" : "rgba(255, 255, 255, 0.66)"}
        fallbackClassName="border border-composer-border bg-sheet"
        style={{
          borderRadius: 28,
          borderCurve: "continuous",
          paddingTop: 14,
          paddingBottom: 12,
          paddingHorizontal: 10,
        }}
      >
        <View className="mb-2.5 flex-row items-center justify-between px-2">
          <View className="flex-row items-center gap-2">
            <Text className="text-sm font-t3-bold text-foreground">
              <T>Apps</T>
            </Text>
          </View>
          <View className="flex-row items-center gap-2">
            <Text className="text-2xs text-foreground-muted">
              <T>Hold to pin</T>
            </Text>
            {props.onOpenSettings ? (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={gt("Settings")}
                hitSlop={6}
                onPress={() => {
                  void Haptics.selectionAsync().catch(() => {});
                  props.onOpenSettings?.();
                }}
                className="size-7 items-center justify-center rounded-full bg-subtle active:opacity-70"
              >
                <SymbolView
                  name="gearshape"
                  size={13}
                  tintColorClassName="accent-icon"
                  type="monochrome"
                />
              </Pressable>
            ) : null}
            {props.onConnectWorkspace ? (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={gt("Connect workspace")}
                hitSlop={6}
                onPress={() => {
                  void Haptics.selectionAsync().catch(() => {});
                  props.onConnectWorkspace?.();
                }}
                className="size-7 items-center justify-center rounded-full bg-subtle active:opacity-70"
              >
                <SymbolView
                  name="plus"
                  size={12}
                  tintColorClassName="accent-icon"
                  type="monochrome"
                />
              </Pressable>
            ) : null}
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={gt("Close apps")}
              hitSlop={6}
              onPress={() => {
                void Haptics.selectionAsync().catch(() => {});
                props.onClose();
              }}
              className="size-7 items-center justify-center rounded-full bg-subtle active:opacity-70"
            >
              <SymbolView
                name="xmark"
                size={12}
                tintColorClassName="accent-icon"
                type="monochrome"
              />
            </Pressable>
          </View>
        </View>

        <ScrollView
          showsVerticalScrollIndicator={false}
          style={props.maxHeight ? { maxHeight: props.maxHeight } : undefined}
          contentContainerClassName="gap-2"
        >
          {props.onConnectWorkspace && design ? (
            <CreateAppComingSoonRow
              onOpenDesign={() => {
                props.onClose();
                props.onSelectApp(design);
              }}
            />
          ) : null}
          {appSections.map((section) => (
            <View key={section.key}>
              {section.showTitle ? (
                <Text
                  className="px-2 pb-1 pt-1 text-2xs font-t3-bold uppercase text-foreground-muted"
                  numberOfLines={1}
                >
                  {section.title}
                </Text>
              ) : null}
              <View className="flex-row flex-wrap">
                {section.apps.map((app) => {
                  const active = props.activeAppId === app.app;
                  const pinned = pinnedIds.includes(app.app);
                  const isOpen = openIds.includes(app.app);
                  return (
                    <View key={app.app} style={{ width: "25%" }} className="items-center py-2">
                      <Menu
                        shouldOpenOnLongPress
                        actions={[
                          { id: "open", title: gt("Open"), image: "arrow.up.right" },
                          {
                            id: "pin",
                            title: pinned ? gt("Unpin from dock") : gt("Pin to dock"),
                            image: pinned ? "pin.slash" : "pin",
                          },
                          ...(isOpen
                            ? [
                                {
                                  id: "close",
                                  title: gt("Close app"),
                                  image: "xmark.circle",
                                  attributes: { destructive: true as const },
                                },
                              ]
                            : []),
                        ]}
                        onPressAction={({ nativeEvent }) => {
                          void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(
                            () => {},
                          );
                          if (nativeEvent.event === "open") props.onSelectApp(app);
                          else if (nativeEvent.event === "pin") pinnedAppsStore.togglePin(app.app);
                          else if (nativeEvent.event === "close") openAppsStore.closeOpen(app.app);
                        }}
                      >
                        <Pressable
                          accessibilityRole="button"
                          accessibilityLabel={gt("Open {name}", { name: app.name })}
                          accessibilityState={{ selected: active }}
                          onPress={() => {
                            void Haptics.selectionAsync().catch(() => {});
                            props.onSelectApp(app);
                          }}
                          className="w-full items-center gap-1.5 px-1 active:opacity-75"
                        >
                          <View
                            className={cn(
                              "size-[54px] items-center justify-center border",
                              active
                                ? "border-primary/50 bg-primary/15"
                                : "border-border bg-card/90",
                            )}
                            style={{ borderRadius: 16, borderCurve: "continuous" }}
                          >
                            <AppGlyph icon={app.icon} size={22} variant="badge" badgeSize={38} />
                            {pinned ? (
                              <View className="absolute -right-1 -top-1 size-4.5 items-center justify-center rounded-full border border-primary/50 bg-card shadow-xs">
                                <SymbolView
                                  name="pin"
                                  size={9}
                                  tintColorClassName="accent-primary"
                                  type="monochrome"
                                />
                              </View>
                            ) : null}
                            {isOpen ? (
                              <View className="absolute -bottom-1 size-1.5 rounded-full bg-primary" />
                            ) : null}
                          </View>
                          <Text
                            className={cn(
                              "text-center text-2xs font-t3-medium",
                              active ? "text-primary" : "text-foreground",
                            )}
                            numberOfLines={1}
                          >
                            {app.name}
                          </Text>
                          {app.preview ? <Chip size="small" label={gt("Preview")} /> : null}
                        </Pressable>
                      </Menu>
                    </View>
                  );
                })}
              </View>
            </View>
          ))}
        </ScrollView>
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
  const allPinned = usePinnedApps();
  const { showPreviewApps } = usePreviewAppSettings();
  const pinned = withoutLocalBrowser(allPinned).filter((app) => showPreviewApps || !app.preview);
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
