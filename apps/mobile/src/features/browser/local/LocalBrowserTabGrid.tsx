import { displayHost } from "@t3tools/shared/browserLibrary";
import * as Haptics from "expo-haptics";
import { Image } from "expo-image";
import { T, useGT, Var } from "gt-react-native";
import { Pressable, ScrollView, View, useWindowDimensions } from "react-native";
import Animated, { FadeIn, FadeOut, ReduceMotion } from "react-native-reanimated";
import Svg, { Defs, LinearGradient, Rect, Stop } from "react-native-svg";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { SymbolView } from "../../../components/ui/AppSymbol";
import { AppText } from "../../../components/ui/AppText";
import { GlassSurface } from "../../../components/ui/GlassSurface";
import { Menu } from "../../../components/ui/Menu";
import { cn } from "../../../lib/cn";
import { deriveSharedTopBand } from "../../../lib/reserved-regions";
import { useNativeLayoutMetrics } from "../../../native/native-layout-metrics";
import { useAppearancePreferences } from "../../settings/appearance/AppearancePreferencesProvider";
import type { LocalBrowserTab } from "./localBrowserTabs";
import { SiteBadge } from "./SiteBadge";
import { siteAccent, siteLabel } from "./siteIdentity";

// The toolbar floats over arbitrary page thumbnails, so it uses a fixed dark frosted surface
// rather than theme tokens that would vanish over bright or saturated pages.
const TOOLBAR_GLASS_TINT = "rgba(16, 16, 18, 0.62)";
const TOOLBAR_GLASS_FALLBACK = "rgba(28, 28, 30, 0.92)";

/**
 * Safari iOS 26 Tab Overview Grid:
 * - Respects full top safe area / Dynamic Island / Duo status band so cards never collide with system UI
 * - Single floating Liquid Glass bottom action bar (+ New Tab, N Tabs menu, Done) — no duplicate Done button
 * - Live captured snapshots with rich domain-tinted fallback cards so tabs never appear as blank black boxes
 */
export function LocalBrowserTabGrid(props: {
  readonly tabs: ReadonlyArray<LocalBrowserTab>;
  readonly activeTabId: string | null;
  readonly thumbnails: Readonly<Record<string, string>>;
  readonly embedded?: boolean;
  readonly onSelectTab: (id: string) => void;
  readonly onCloseTab: (id: string) => void;
  readonly onCloseOtherTabs: (keepId: string) => void;
  readonly onBookmarkTab: (tab: LocalBrowserTab) => void;
  readonly onNewTab: () => void;
  readonly onDone: () => void;
}) {
  const gt = useGT();
  const insets = useSafeAreaInsets();
  const nativeMetrics = useNativeLayoutMetrics();
  const sharedTop = deriveSharedTopBand(nativeMetrics)?.height ?? 0;
  const { width: windowWidth } = useWindowDimensions();
  const { themeAppearance } = useAppearancePreferences();
  const isDark = themeAppearance === "dark";
  const columns = windowWidth >= 600 ? 3 : 2;
  const cardWidth = columns === 3 ? "33.3333%" : "50%";
  const activeId = props.activeTabId ?? props.tabs[0]?.id ?? null;
  const topSafe = props.embedded ? 8 : Math.max(insets.top, sharedTop) + 8;
  const bottomSafe = props.embedded ? 16 : Math.max(insets.bottom, 16) + 4;

  return (
    <Animated.View
      entering={FadeIn.duration(170).reduceMotion(ReduceMotion.System)}
      exiting={FadeOut.duration(130).reduceMotion(ReduceMotion.System)}
      className="absolute inset-0 z-30 bg-screen"
      style={{ paddingTop: topSafe }}
    >
      <ScrollView
        className="flex-1"
        showsVerticalScrollIndicator={false}
        contentContainerStyle={{
          paddingHorizontal: 10,
          paddingTop: 6,
          paddingBottom: bottomSafe + 72,
        }}
      >
        <View className="flex-row flex-wrap">
          {props.tabs.map((tab) => {
            const active = tab.id === activeId;
            const thumb = props.thumbnails[tab.id];
            const hasUrl = tab.url.length > 0;
            const title = hasUrl ? siteLabel(tab.url, tab.title) : gt("Start Page");
            const host = hasUrl ? displayHost(tab.url) : "";
            const accent = hasUrl ? siteAccent(tab.url, isDark) : null;

            return (
              <View key={tab.id} style={{ width: cardWidth }} className="p-1.5">
                <Menu
                  shouldOpenOnLongPress
                  actions={[
                    ...(hasUrl
                      ? [
                          {
                            id: "bookmark",
                            title: gt("Bookmark this page"),
                            image: "star",
                          },
                        ]
                      : []),
                    ...(props.tabs.length > 1
                      ? [
                          {
                            id: "close-others",
                            title: gt("Close other tabs"),
                            image: "xmark.circle",
                          },
                        ]
                      : []),
                    {
                      id: "close",
                      title: gt("Close tab"),
                      image: "xmark",
                      attributes: { destructive: true as const },
                    },
                  ]}
                  onPressAction={({ nativeEvent }) => {
                    void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
                    if (nativeEvent.event === "bookmark") props.onBookmarkTab(tab);
                    else if (nativeEvent.event === "close-others") props.onCloseOtherTabs(tab.id);
                    else if (nativeEvent.event === "close") props.onCloseTab(tab.id);
                  }}
                >
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={gt("Switch to tab {title}", { title })}
                    accessibilityState={{ selected: active }}
                    onPress={() => {
                      void Haptics.selectionAsync().catch(() => {});
                      props.onSelectTab(tab.id);
                    }}
                    className={cn(
                      "overflow-hidden bg-card active:opacity-85",
                      active ? "border-2 border-primary" : "border border-border",
                    )}
                    style={{
                      borderRadius: 18,
                      borderCurve: "continuous",
                      aspectRatio: 0.84,
                    }}
                  >
                    {/* Compact Safari card header */}
                    <View className="flex-row items-center gap-1.5 border-b border-border-subtle bg-sheet px-2.5 py-1.5">
                      {hasUrl ? (
                        <SiteBadge url={tab.url} size={18} radius={5} />
                      ) : (
                        <View className="size-[18px] items-center justify-center rounded-md bg-primary/15">
                          <SymbolView
                            name="globe"
                            size={10}
                            tintColorClassName="accent-primary"
                            type="monochrome"
                          />
                        </View>
                      )}
                      <AppText
                        className="min-w-0 flex-1 text-xs font-t3-medium text-foreground"
                        numberOfLines={1}
                      >
                        {title}
                      </AppText>
                      <Pressable
                        accessibilityRole="button"
                        accessibilityLabel={gt("Close tab")}
                        hitSlop={8}
                        onPress={(event) => {
                          event.stopPropagation();
                          void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(
                            () => {},
                          );
                          props.onCloseTab(tab.id);
                        }}
                        className="size-6 items-center justify-center rounded-full bg-subtle active:opacity-70"
                      >
                        <SymbolView
                          name="xmark"
                          size={10}
                          tintColorClassName="accent-icon"
                          type="monochrome"
                        />
                      </Pressable>
                    </View>

                    {/* Live page preview or tinted domain hero card */}
                    <View className="flex-1 bg-card">
                      {thumb ? (
                        <Image
                          source={{ uri: thumb }}
                          contentFit="cover"
                          contentPosition="top"
                          style={{ position: "absolute", inset: 0 }}
                        />
                      ) : hasUrl && accent ? (
                        <View
                          className="flex-1 items-center justify-center gap-2.5 px-3"
                          style={{ backgroundColor: accent.bg }}
                        >
                          <SiteBadge url={tab.url} size={44} radius={13} />
                          <View className="rounded-full bg-sheet/80 px-2.5 py-0.5">
                            <AppText
                              className="text-center text-2xs font-t3-medium text-foreground"
                              numberOfLines={1}
                            >
                              {host}
                            </AppText>
                          </View>
                        </View>
                      ) : (
                        <View className="flex-1 items-center justify-center gap-2 bg-sheet-solid px-3">
                          <View className="size-10 items-center justify-center rounded-2xl bg-subtle">
                            <SymbolView
                              name="magnifyingglass"
                              size={17}
                              tintColorClassName="accent-icon-muted"
                              type="monochrome"
                            />
                          </View>
                          <AppText className="text-2xs font-t3-medium text-foreground-muted">
                            <T>Start Page</T>
                          </AppText>
                        </View>
                      )}
                    </View>
                  </Pressable>
                </Menu>
              </View>
            );
          })}
        </View>
      </ScrollView>

      {/* Scrim keeps the floating controls legible over bright page thumbnails. */}
      <View
        pointerEvents="none"
        className="absolute inset-x-0 bottom-0"
        style={{ height: bottomSafe + 96 }}
      >
        <Svg width="100%" height="100%">
          <Defs>
            <LinearGradient id="tab-grid-bottom-scrim" x1="0%" x2="0%" y1="0%" y2="100%">
              <Stop offset={0} stopColor="#000000" stopOpacity={0} />
              <Stop offset={0.55} stopColor="#000000" stopOpacity={isDark ? 0.55 : 0.32} />
              <Stop offset={1} stopColor="#000000" stopOpacity={isDark ? 0.8 : 0.5} />
            </LinearGradient>
          </Defs>
          <Rect width="100%" height="100%" fill="url(#tab-grid-bottom-scrim)" />
        </Svg>
      </View>

      {/* Single floating Liquid Glass bottom toolbar */}
      <View
        pointerEvents="box-none"
        className="absolute inset-x-0 flex-row items-center justify-between px-4"
        style={{ bottom: bottomSafe }}
      >
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={gt("New tab")}
          hitSlop={6}
          onPress={() => {
            void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
            props.onNewTab();
          }}
          className="active:opacity-75"
        >
          <GlassSurface
            chrome="none"
            className="items-center justify-center border border-white/15 shadow-lg shadow-adaptive-black-a10-a25"
            glassEffectStyle="regular"
            tintColor={TOOLBAR_GLASS_TINT}
            fallbackColor={TOOLBAR_GLASS_FALLBACK}
            style={{ width: 46, height: 46, borderRadius: 23, borderCurve: "continuous" }}
          >
            <SymbolView name="plus" size={20} tintColorClassName="accent-white" type="monochrome" />
          </GlassSurface>
        </Pressable>

        {props.tabs.length > 1 && activeId ? (
          <Menu
            shouldOpenOnLongPress={false}
            actions={[
              {
                id: "close-others",
                title: gt("Close other tabs"),
                image: "xmark.circle",
                attributes: { destructive: true as const },
              },
            ]}
            onPressAction={({ nativeEvent }) => {
              if (nativeEvent.event === "close-others") {
                void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
                props.onCloseOtherTabs(activeId);
              }
            }}
          >
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={gt("Tab options")}
              onPress={() => {}}
              className="active:opacity-75"
            >
              <GlassSurface
                chrome="none"
                className="flex-row items-center gap-1.5 border border-white/15 px-4"
                glassEffectStyle="regular"
                tintColor={TOOLBAR_GLASS_TINT}
                fallbackColor={TOOLBAR_GLASS_FALLBACK}
                style={{ height: 42, borderRadius: 21, borderCurve: "continuous" }}
              >
                <AppText className="text-xs font-t3-bold text-white">
                  <T>
                    <Var>{props.tabs.length}</Var> Tabs
                  </T>
                </AppText>
                <SymbolView
                  name="chevron.down"
                  size={10}
                  tintColorClassName="accent-white"
                  type="monochrome"
                />
              </GlassSurface>
            </Pressable>
          </Menu>
        ) : null}

        <Pressable
          accessibilityRole="button"
          accessibilityLabel={gt("Done")}
          hitSlop={6}
          onPress={() => {
            void Haptics.selectionAsync().catch(() => {});
            props.onDone();
          }}
          className="active:opacity-75"
        >
          <View
            className="items-center justify-center bg-primary px-5 shadow-lg shadow-adaptive-black-a10-a25"
            style={{ height: 46, borderRadius: 23, borderCurve: "continuous" }}
          >
            <AppText className="text-sm font-t3-bold text-primary-foreground">
              <T>Done</T>
            </AppText>
          </View>
        </Pressable>
      </View>
    </Animated.View>
  );
}
