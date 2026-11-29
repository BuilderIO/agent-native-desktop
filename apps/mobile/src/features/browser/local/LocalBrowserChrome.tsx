import { BlurView } from "expo-blur";
import * as Haptics from "expo-haptics";
import type { MenuAction } from "@react-native-menu/menu";
import { useGT } from "gt-react-native";
import { useEffect, useRef, useState } from "react";
import {
  Platform,
  Pressable,
  StyleSheet,
  TextInput,
  View,
  useWindowDimensions,
  type TextInputInstance,
} from "react-native";
import { GestureDetector, usePanGesture } from "react-native-gesture-handler";
import Animated, {
  interpolate,
  ReduceMotion,
  runOnJS,
  useAnimatedStyle,
  useDerivedValue,
  withTiming,
} from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { SymbolView, type AppSymbolName } from "../../../components/ui/AppSymbol";
import { AppText } from "../../../components/ui/AppText";
import { GlassSurface } from "../../../components/ui/GlassSurface";
import { Menu } from "../../../components/ui/Menu";
import { deriveSharedTopBand } from "../../../lib/reserved-regions";
import { isDarkThemeColor, themeColorWithAlpha } from "../../../lib/mobileTheme";
import { useNativeLayoutMetrics } from "../../../native/native-layout-metrics";
import { useAppearancePreferences } from "../../settings/appearance/AppearancePreferencesProvider";
import { SiteBadge } from "./SiteBadge";
import { formatAddressHost, isSecureUrl } from "./siteIdentity";

const BAR_ROW_HEIGHT = 42;
const BAR_PAD_TOP = 6;
const BAR_PAD_BOTTOM = 7;
const COMPACT_PILL_HEIGHT = 28;
const COMPACT_PAD_BOTTOM = 6;

export interface BrowserChromePalette {
  readonly ink: string;
  readonly icon: string;
  readonly mutedInk: string;
  readonly hairline: string;
  readonly omniboxTint: string;
  readonly omniboxBorder: string;
  readonly omniboxShadow: string;
  readonly accent: string;
}

// Light pages get iOS system fills and hairlines instead of black outlines, so a white site reads
// as frosted glass rather than a stark black-and-white frame.
export function browserChromePalette(darkSurface: boolean): BrowserChromePalette {
  return darkSurface
    ? {
        ink: "#ffffff",
        icon: "rgba(235, 235, 245, 0.86)",
        mutedInk: "rgba(235, 235, 245, 0.6)",
        hairline: "rgba(255, 255, 255, 0.08)",
        omniboxTint: "rgba(118, 118, 128, 0.24)",
        omniboxBorder: "rgba(255, 255, 255, 0.08)",
        omniboxShadow: "rgba(0, 0, 0, 0.32)",
        accent: "#0a84ff",
      }
    : {
        ink: "#1c1c1e",
        icon: "#3c3c43",
        mutedInk: "rgba(60, 60, 67, 0.6)",
        hairline: "rgba(0, 0, 0, 0.06)",
        omniboxTint: "rgba(118, 118, 128, 0.12)",
        omniboxBorder: "rgba(0, 0, 0, 0.06)",
        omniboxShadow: "rgba(0, 0, 0, 0.08)",
        accent: "#007aff",
      };
}

export interface LocalBrowserChromeProps {
  readonly url: string;
  readonly loading: boolean;
  readonly progress: number;
  readonly canGoBack: boolean;
  readonly canGoForward: boolean;
  readonly tabCount: number;
  readonly compact: boolean;
  readonly embedded: boolean;
  readonly pageColor?: string | null;
  readonly menuActions: ReadonlyArray<MenuAction>;
  readonly focusTrigger?: number;
  readonly onExpand: () => void;
  readonly onClose?: () => void;
  readonly onBack: () => void;
  readonly onForward: () => void;
  readonly onReload: () => void;
  readonly onStop: () => void;
  readonly onSubmit: (value: string) => void;
  readonly onDraftChange: (draft: string | null) => void;
  readonly onOpenTabGrid: () => void;
  readonly onCycleTab: (delta: -1 | 1) => void;
  readonly onMenuAction: (id: string) => void;
}

function ChromeIconButton(props: {
  readonly icon: AppSymbolName;
  readonly label: string;
  readonly disabled?: boolean;
  readonly inkColor: string;
  readonly onPress: () => void;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={props.label}
      accessibilityState={{ disabled: props.disabled === true }}
      disabled={props.disabled}
      hitSlop={4}
      onPress={() => {
        void Haptics.selectionAsync().catch(() => {});
        props.onPress();
      }}
      className="size-10 items-center justify-center rounded-full active:opacity-65"
      style={{ opacity: props.disabled ? 0.34 : 1 }}
    >
      <SymbolView name={props.icon} size={17} tintColor={props.inkColor} type="monochrome" />
    </Pressable>
  );
}

/**
 * Top-anchored so the bottom prompt bar and dock stay unobstructed; swiping the address pill
 * flips tabs, and the bar collapses to a domain capsule while scrolling down.
 */
export function LocalBrowserChrome(props: LocalBrowserChromeProps) {
  const gt = useGT();
  const insets = useSafeAreaInsets();
  const nativeMetrics = useNativeLayoutMetrics();
  const sharedTop = deriveSharedTopBand(nativeMetrics)?.height ?? 0;
  const { width: windowWidth } = useWindowDimensions();
  const { themeAppearance, themeVariables } = useAppearancePreferences();
  const inputRef = useRef<TextInputInstance>(null);
  const lastFocusTriggerRef = useRef(props.focusTrigger ?? 0);
  const [draft, setDraft] = useState<string | null>(null);
  const editing = draft !== null;
  const isWide = windowWidth >= 600;

  const focusTrigger = props.focusTrigger ?? 0;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- focusing the native input is an imperative side effect of a new trigger
  useEffect(() => {
    if (!focusTrigger || focusTrigger === lastFocusTriggerRef.current) return;
    lastFocusTriggerRef.current = focusTrigger;
    const frame = requestAnimationFrame(() => inputRef.current?.focus());
    return () => cancelAnimationFrame(frame);
  }, [focusTrigger]);

  const updateDraft = (next: string | null) => {
    setDraft(next);
    props.onDraftChange(next);
  };

  const surfaceColor = props.pageColor || themeVariables["--color-sheet-solid"];
  const darkSurface = props.pageColor
    ? isDarkThemeColor(props.pageColor)
    : themeAppearance === "dark";
  const palette = browserChromePalette(darkSurface);
  const inkColor = palette.ink;
  const iconColor = palette.icon;
  const mutedInkColor = palette.mutedInk;

  const topSafe = props.embedded ? 0 : Math.max(insets.top, sharedTop);
  const expandedHeight = topSafe + BAR_PAD_TOP + BAR_ROW_HEIGHT + BAR_PAD_BOTTOM;
  const compactHeight = topSafe + COMPACT_PILL_HEIGHT + COMPACT_PAD_BOTTOM;
  const isCompact = props.compact && !editing;

  const collapseProgress = useDerivedValue(() =>
    withTiming(isCompact ? 1 : 0, {
      duration: 240,
      reduceMotion: ReduceMotion.System,
    }),
  );

  const containerStyle = useAnimatedStyle(() => ({
    height: interpolate(collapseProgress.value, [0, 1], [expandedHeight, compactHeight]),
  }));

  const expandedRowStyle = useAnimatedStyle(() => ({
    opacity: interpolate(collapseProgress.value, [0, 0.55], [1, 0], "clamp"),
    transform: [{ scale: interpolate(collapseProgress.value, [0, 1], [1, 0.94]) }],
  }));

  const compactRowStyle = useAnimatedStyle(() => ({
    opacity: interpolate(collapseProgress.value, [0.45, 1], [0, 1], "clamp"),
  }));

  const loadFraction = useDerivedValue(() =>
    withTiming(props.loading ? Math.max(0.14, Math.min(0.94, props.progress)) : 1, {
      duration: props.loading ? 180 : 160,
      reduceMotion: ReduceMotion.System,
    }),
  );
  const loadOpacity = useDerivedValue(() =>
    withTiming(props.loading ? 1 : 0, {
      duration: props.loading ? 100 : 280,
      reduceMotion: ReduceMotion.System,
    }),
  );
  const progressBarStyle = useAnimatedStyle(() => ({
    opacity: loadOpacity.value,
    width: `${Math.round(loadFraction.value * 100)}%`,
  }));

  const swipeTabGesture = usePanGesture({
    enabled: !editing && props.tabCount > 1,
    activeOffsetX: [-16, 16],
    failOffsetY: [-14, 14],
    onDeactivate: (event) => {
      if (event.canceled) return;
      if (event.translationX < -32 || event.velocityX < -380) {
        runOnJS(props.onCycleTab)(1);
      } else if (event.translationX > 32 || event.velocityX > 380) {
        runOnJS(props.onCycleTab)(-1);
      }
    },
  });

  const hostLabel = formatAddressHost(props.url);
  const secure = isSecureUrl(props.url);
  const tabBadgeText = props.tabCount > 99 ? "99+" : String(Math.max(1, props.tabCount));
  const showBack = !editing && (props.canGoBack || props.url !== "" || isWide);
  const showForward = !editing && (props.canGoForward || isWide);

  return (
    <Animated.View style={[{ overflow: "hidden" }, containerStyle]}>
      {Platform.OS === "ios" ? (
        <BlurView
          pointerEvents="none"
          intensity={64}
          tint={darkSurface ? "dark" : "light"}
          style={StyleSheet.absoluteFill}
        />
      ) : null}
      <View
        pointerEvents="none"
        style={[
          StyleSheet.absoluteFill,
          { backgroundColor: themeColorWithAlpha(surfaceColor, Platform.OS === "ios" ? 0.78 : 1) },
        ]}
      />

      {/* Expanded Safari Liquid Glass navigation & omnibox row */}
      <Animated.View
        pointerEvents={isCompact ? "none" : "auto"}
        style={[
          {
            position: "absolute",
            top: topSafe + BAR_PAD_TOP,
            left: 0,
            right: 0,
            height: BAR_ROW_HEIGHT,
            justifyContent: "center",
          },
          expandedRowStyle,
        ]}
      >
        <View className="flex-row items-center gap-1 px-2.5">
          {!editing && !props.embedded && props.onClose ? (
            <ChromeIconButton
              icon="xmark"
              label={gt("Close browser")}
              inkColor={iconColor}
              onPress={props.onClose}
            />
          ) : null}

          {showBack || showForward ? (
            <View className="flex-row items-center">
              {showBack ? (
                <ChromeIconButton
                  icon="chevron.left"
                  label={gt("Back", { $context: "browser history" })}
                  disabled={!props.canGoBack}
                  inkColor={iconColor}
                  onPress={props.onBack}
                />
              ) : null}
              {showForward ? (
                <ChromeIconButton
                  icon="chevron.right"
                  label={gt("Forward", { $context: "browser history" })}
                  disabled={!props.canGoForward}
                  inkColor={iconColor}
                  onPress={props.onForward}
                />
              ) : null}
            </View>
          ) : null}

          {/* Liquid Glass Omnibox Pill (swipe left/right to switch tabs) */}
          <View className="min-w-0 flex-1 items-center">
            <GestureDetector gesture={swipeTabGesture}>
              <View className="w-full max-w-2xl">
                <GlassSurface
                  chrome="none"
                  glassEffectStyle="regular"
                  tintColor={palette.omniboxTint}
                  fallbackColor={palette.omniboxTint}
                  style={{
                    height: 40,
                    borderRadius: 20,
                    borderCurve: "continuous",
                    borderWidth: StyleSheet.hairlineWidth,
                    borderColor: palette.omniboxBorder,
                    boxShadow: `0 2px 10px ${palette.omniboxShadow}`,
                    flexDirection: "row",
                    alignItems: "center",
                    paddingLeft: 12,
                    paddingRight: 4,
                  }}
                >
                  <View className="mr-1.5 items-center justify-center">
                    {!editing && hostLabel ? (
                      <SiteBadge url={props.url} size={20} radius={6} />
                    ) : (
                      <SymbolView
                        name="magnifyingglass"
                        size={14}
                        tintColor={mutedInkColor}
                        type="monochrome"
                      />
                    )}
                  </View>

                  <TextInput
                    ref={inputRef}
                    accessibilityLabel={gt("Address", { $context: "browser address bar" })}
                    value={draft ?? hostLabel}
                    onFocus={() => updateDraft(props.url)}
                    onChangeText={updateDraft}
                    onBlur={() => updateDraft(null)}
                    onSubmitEditing={() => {
                      const submitted = (draft ?? props.url).trim();
                      updateDraft(null);
                      if (submitted.length > 0) props.onSubmit(submitted);
                    }}
                    placeholder={gt("Search or enter website")}
                    placeholderTextColor={mutedInkColor}
                    selectionColor={palette.accent}
                    autoCapitalize="none"
                    autoCorrect={false}
                    keyboardType="url"
                    returnKeyType="go"
                    selectTextOnFocus
                    lineBreakModeIOS="middle"
                    numberOfLines={1}
                    textAlign={editing ? "left" : "center"}
                    className="h-10 min-w-0 flex-1 font-sans text-[15px]"
                    style={{ color: inkColor }}
                  />

                  {editing ? (
                    draft.length > 0 ? (
                      <Pressable
                        accessibilityRole="button"
                        accessibilityLabel={gt("Clear address")}
                        hitSlop={6}
                        onPress={() => updateDraft("")}
                        className="size-8 items-center justify-center rounded-full active:opacity-65"
                      >
                        <SymbolView
                          name="xmark.circle.fill"
                          size={16}
                          tintColor={mutedInkColor}
                          type="monochrome"
                        />
                      </Pressable>
                    ) : null
                  ) : props.url !== "" ? (
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel={props.loading ? gt("Stop loading") : gt("Reload page")}
                      hitSlop={4}
                      onPress={() => {
                        void Haptics.selectionAsync().catch(() => {});
                        if (props.loading) props.onStop();
                        else props.onReload();
                      }}
                      className="size-8 items-center justify-center rounded-full active:opacity-65"
                    >
                      <SymbolView
                        name={props.loading ? "xmark" : "arrow.clockwise"}
                        size={14}
                        tintColor={mutedInkColor}
                        type="monochrome"
                      />
                    </Pressable>
                  ) : null}
                </GlassSurface>
              </View>
            </GestureDetector>
          </View>

          {editing ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={gt("Cancel")}
              hitSlop={6}
              onPress={() => {
                inputRef.current?.blur();
                updateDraft(null);
              }}
              className="h-10 items-center justify-center px-2 active:opacity-65"
            >
              <AppText className="text-sm font-t3-medium text-primary">{gt("Cancel")}</AppText>
            </Pressable>
          ) : (
            <View className="flex-row items-center">
              {/* Iconic Safari Tab Switcher button with live tab count badge */}
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={gt("Show all tabs")}
                hitSlop={4}
                onPress={() => {
                  void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
                  props.onOpenTabGrid();
                }}
                className="size-10 items-center justify-center rounded-full active:opacity-65"
              >
                <View
                  className="items-center justify-center"
                  style={{
                    minWidth: 22,
                    height: 22,
                    paddingHorizontal: 4,
                    borderRadius: 6,
                    borderCurve: "continuous",
                    borderWidth: 1.5,
                    borderColor: iconColor,
                  }}
                >
                  <AppText
                    className="font-t3-bold"
                    style={{
                      color: iconColor,
                      fontSize: tabBadgeText.length > 2 ? 9 : 11,
                      lineHeight: 13,
                    }}
                  >
                    {tabBadgeText}
                  </AppText>
                </View>
              </Pressable>

              <Menu
                shouldOpenOnLongPress={false}
                actions={[...props.menuActions]}
                onPressAction={({ nativeEvent }) => {
                  void Haptics.selectionAsync().catch(() => {});
                  props.onMenuAction(nativeEvent.event);
                }}
              >
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={gt("Browser options")}
                  hitSlop={4}
                  onPress={() => {}}
                  className="size-10 items-center justify-center rounded-full active:opacity-65"
                >
                  <SymbolView name="ellipsis" size={17} tintColor={iconColor} type="monochrome" />
                </Pressable>
              </Menu>
            </View>
          )}
        </View>
      </Animated.View>

      {/* Collapsed scroll-down floating domain pill */}
      <Animated.View
        pointerEvents={isCompact ? "auto" : "none"}
        style={[
          {
            position: "absolute",
            top: topSafe,
            left: 0,
            right: 0,
            height: COMPACT_PILL_HEIGHT,
            alignItems: "center",
            justifyContent: "center",
          },
          compactRowStyle,
        ]}
      >
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={gt("Show address bar")}
          onPress={() => {
            void Haptics.selectionAsync().catch(() => {});
            props.onExpand();
          }}
          className="flex-row items-center gap-1 rounded-full px-3 py-1 active:opacity-70"
        >
          {secure ? (
            <SymbolView name="globe" size={10} tintColor={palette.accent} type="monochrome" />
          ) : null}
          <AppText
            className="max-w-52 text-xs font-t3-medium"
            style={{ color: inkColor }}
            numberOfLines={1}
          >
            {hostLabel}
          </AppText>
        </Pressable>
      </Animated.View>

      {/* Hairline bottom divider */}
      <View
        pointerEvents="none"
        style={{
          position: "absolute",
          left: 0,
          right: 0,
          bottom: 0,
          height: StyleSheet.hairlineWidth,
          backgroundColor: palette.hairline,
        }}
      />

      {/* Safari 2.5px animated full-width load progress bar */}
      <Animated.View
        pointerEvents="none"
        style={[
          {
            position: "absolute",
            left: 0,
            bottom: 0,
            height: 2.5,
            backgroundColor: palette.accent,
          },
          progressBarStyle,
        ]}
      />
    </Animated.View>
  );
}
