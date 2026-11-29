import {
  displayHost,
  type BrowserBookmark,
  type BrowserHistoryEntry,
} from "@t3tools/shared/browserLibrary";
import * as Haptics from "expo-haptics";
import { T, useGT } from "gt-react-native";
import { useRef, useState } from "react";
import { Pressable, ScrollView, View, type TextInputInstance } from "react-native";
import Animated, { FadeIn, FadeOut, ReduceMotion } from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { SymbolView } from "../../../components/ui/AppSymbol";
import { AppText } from "../../../components/ui/AppText";
import { Menu } from "../../../components/ui/Menu";
import { SearchField } from "../../../components/ui/SearchField";
import { cn } from "../../../lib/cn";
import { deriveSharedTopBand } from "../../../lib/reserved-regions";
import { useNativeLayoutMetrics } from "../../../native/native-layout-metrics";
import { SiteBadge } from "./SiteBadge";
import { groupHistoryByDay, siteLabel, type HistoryGroupKey } from "./siteIdentity";

export type BrowserLibrarySection = "bookmarks" | "history";

/** Native Safari-style Bookmarks & History overlay sheet with full safe-area awareness and search. */
export function LocalBrowserLibrarySheet(props: {
  readonly initialSection: BrowserLibrarySection;
  readonly bookmarks: ReadonlyArray<BrowserBookmark>;
  readonly history: ReadonlyArray<BrowserHistoryEntry>;
  readonly embedded?: boolean;
  readonly onOpen: (url: string) => void;
  readonly onOpenInNewTab: (url: string) => void;
  readonly onRemoveBookmark: (id: string) => void;
  readonly onClearHistory: (since: number | null) => void;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const insets = useSafeAreaInsets();
  const nativeMetrics = useNativeLayoutMetrics();
  const sharedTop = deriveSharedTopBand(nativeMetrics)?.height ?? 0;
  const searchRef = useRef<TextInputInstance>(null);
  const [section, setSection] = useState<BrowserLibrarySection>(props.initialSection);
  const [query, setQuery] = useState("");
  const trimmed = query.trim().toLowerCase();
  const topSafe = props.embedded ? 8 : Math.max(insets.top, sharedTop) + 8;

  const filteredBookmarks =
    trimmed.length === 0
      ? props.bookmarks
      : props.bookmarks.filter(
          (entry) =>
            entry.title.toLowerCase().includes(trimmed) ||
            entry.url.toLowerCase().includes(trimmed),
        );

  const filteredHistory =
    trimmed.length === 0
      ? props.history
      : props.history.filter(
          (entry) =>
            entry.title.toLowerCase().includes(trimmed) ||
            entry.url.toLowerCase().includes(trimmed),
        );

  const [now] = useState(() => Date.now());
  const historyGroups = groupHistoryByDay(filteredHistory, now);
  const groupTitle = (key: HistoryGroupKey) => {
    if (key === "today") return gt("Today");
    if (key === "yesterday") return gt("Yesterday");
    return gt("Earlier");
  };

  return (
    <Animated.View
      entering={FadeIn.duration(160).reduceMotion(ReduceMotion.System)}
      exiting={FadeOut.duration(120).reduceMotion(ReduceMotion.System)}
      className="absolute inset-0 z-30 bg-screen"
      style={{ paddingTop: topSafe }}
    >
      {/* Top bar: high-contrast native segmented control + Done cleanly below status island */}
      <View className="flex-row items-center justify-between gap-3 border-b border-border-subtle px-4 pb-3 pt-1">
        <View className="flex-1 flex-row rounded-xl border border-border-subtle bg-subtle p-1">
          {(["bookmarks", "history"] as const).map((tab) => {
            const active = section === tab;
            return (
              <Pressable
                key={tab}
                accessibilityRole="tab"
                accessibilityState={{ selected: active }}
                onPress={() => {
                  void Haptics.selectionAsync().catch(() => {});
                  setSection(tab);
                }}
                className={cn(
                  "h-8 flex-1 flex-row items-center justify-center gap-1.5 rounded-lg",
                  active ? "border border-border bg-card shadow-xs" : "bg-transparent",
                )}
              >
                <SymbolView
                  name={tab === "bookmarks" ? "star.fill" : "clock"}
                  size={12}
                  tintColorClassName={active ? "accent-primary" : "accent-icon-muted"}
                  type="monochrome"
                />
                <AppText
                  className={cn(
                    "text-xs font-t3-bold",
                    active ? "text-foreground" : "text-foreground-muted",
                  )}
                >
                  {tab === "bookmarks" ? gt("Bookmarks") : gt("History")}
                </AppText>
              </Pressable>
            );
          })}
        </View>

        <Pressable
          accessibilityRole="button"
          accessibilityLabel={gt("Done")}
          hitSlop={8}
          onPress={() => {
            void Haptics.selectionAsync().catch(() => {});
            props.onClose();
          }}
          className="px-1.5 py-1 active:opacity-70"
        >
          <AppText className="text-sm font-t3-bold text-primary">
            <T>Done</T>
          </AppText>
        </Pressable>
      </View>

      {/* Aligned search field + subtle Clear trigger */}
      <View className="flex-row items-center gap-2 px-4 pb-2 pt-3">
        <View className="min-w-0 flex-1">
          <SearchField
            autoFocus={false}
            inputRef={searchRef}
            accessibilityLabel={
              section === "bookmarks" ? gt("Search bookmarks") : gt("Search history")
            }
            clearAccessibilityLabel={gt("Clear search")}
            placeholder={section === "bookmarks" ? gt("Search bookmarks") : gt("Search history")}
            value={query}
            onChangeText={setQuery}
          />
        </View>
        {section === "history" && props.history.length > 0 ? (
          <Menu
            shouldOpenOnLongPress={false}
            actions={[
              { id: "hour", title: gt("Clear last hour"), image: "clock" },
              { id: "today", title: gt("Clear today"), image: "clock" },
              {
                id: "all",
                title: gt("Clear all history"),
                image: "trash",
                attributes: { destructive: true as const },
              },
            ]}
            onPressAction={({ nativeEvent }) => {
              void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
              const currentNow = Date.now();
              if (nativeEvent.event === "hour") props.onClearHistory(currentNow - 3_600_000);
              else if (nativeEvent.event === "today") {
                const start = new Date(currentNow);
                start.setHours(0, 0, 0, 0);
                props.onClearHistory(start.getTime());
              } else if (nativeEvent.event === "all") props.onClearHistory(null);
            }}
          >
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={gt("Clear history")}
              onPress={() => {}}
              className="h-9 items-center justify-center rounded-full border border-border bg-card px-3.5 active:opacity-70"
            >
              <AppText className="text-xs font-t3-medium text-danger-foreground">
                <T>Clear</T>
              </AppText>
            </Pressable>
          </Menu>
        ) : null}
      </View>

      <ScrollView
        className="flex-1"
        keyboardDismissMode="on-drag"
        showsVerticalScrollIndicator={false}
        contentContainerStyle={{ paddingHorizontal: 16, paddingTop: 6, paddingBottom: 32, gap: 16 }}
      >
        {section === "bookmarks" ? (
          filteredBookmarks.length === 0 ? (
            <View className="items-center gap-2 py-16">
              <View className="size-12 items-center justify-center rounded-2xl bg-subtle">
                <SymbolView
                  name="star"
                  size={20}
                  tintColorClassName="accent-icon-muted"
                  type="monochrome"
                />
              </View>
              <AppText className="text-sm font-t3-bold text-foreground">
                <T>No bookmarks yet</T>
              </AppText>
              <AppText className="max-w-64 text-center text-xs text-foreground-muted">
                <T>Bookmark any page from the menu to keep it one tap away.</T>
              </AppText>
            </View>
          ) : (
            <View className="overflow-hidden rounded-2xl border border-border bg-card">
              {filteredBookmarks.map((bookmark, index) => {
                const title = siteLabel(bookmark.url, bookmark.title);
                const host = displayHost(bookmark.url);
                const showHost = title.toLowerCase() !== host.toLowerCase();
                return (
                  <Menu
                    key={bookmark.id}
                    shouldOpenOnLongPress
                    actions={[
                      { id: "new-tab", title: gt("Open in new tab"), image: "plus" },
                      {
                        id: "remove",
                        title: gt("Remove bookmark"),
                        image: "trash",
                        attributes: { destructive: true as const },
                      },
                    ]}
                    onPressAction={({ nativeEvent }) => {
                      void Haptics.selectionAsync().catch(() => {});
                      if (nativeEvent.event === "new-tab") {
                        props.onOpenInNewTab(bookmark.url);
                        props.onClose();
                      } else if (nativeEvent.event === "remove") {
                        props.onRemoveBookmark(bookmark.id);
                      }
                    }}
                  >
                    <Pressable
                      accessibilityRole="button"
                      onPress={() => {
                        void Haptics.selectionAsync().catch(() => {});
                        props.onOpen(bookmark.url);
                        props.onClose();
                      }}
                      className={cn(
                        "min-h-12 flex-row items-center gap-3 px-3.5 py-2 active:bg-subtle",
                        index > 0 && "border-t border-border-subtle",
                      )}
                    >
                      <SiteBadge url={bookmark.url} size={30} radius={8} />
                      <View className="min-w-0 flex-1">
                        <AppText
                          className="text-sm font-t3-medium text-foreground"
                          numberOfLines={1}
                        >
                          {title}
                        </AppText>
                        {showHost ? (
                          <AppText className="text-xs text-foreground-muted" numberOfLines={1}>
                            {host}
                          </AppText>
                        ) : null}
                      </View>
                      <SymbolView
                        name="chevron.right"
                        size={11}
                        tintColorClassName="accent-icon-muted"
                        type="monochrome"
                      />
                    </Pressable>
                  </Menu>
                );
              })}
            </View>
          )
        ) : historyGroups.length === 0 ? (
          <View className="items-center gap-2 py-16">
            <View className="size-12 items-center justify-center rounded-2xl bg-subtle">
              <SymbolView
                name="clock"
                size={20}
                tintColorClassName="accent-icon-muted"
                type="monochrome"
              />
            </View>
            <AppText className="text-sm font-t3-bold text-foreground">
              <T>No history yet</T>
            </AppText>
            <AppText className="max-w-64 text-center text-xs text-foreground-muted">
              <T>Pages you visit appear here for quick access.</T>
            </AppText>
          </View>
        ) : (
          historyGroups.map((group) => (
            <View key={group.key} className="gap-2">
              <AppText className="px-1 text-[13px] font-t3-bold text-foreground-muted">
                {groupTitle(group.key)}
              </AppText>
              <View className="overflow-hidden rounded-2xl border border-border bg-card">
                {group.entries.map((entry, index) => {
                  const title = siteLabel(entry.url, entry.title);
                  const host = displayHost(entry.url);
                  const showHost = title.toLowerCase() !== host.toLowerCase();
                  return (
                    <Menu
                      key={entry.url}
                      shouldOpenOnLongPress
                      actions={[{ id: "new-tab", title: gt("Open in new tab"), image: "plus" }]}
                      onPressAction={({ nativeEvent }) => {
                        if (nativeEvent.event === "new-tab") {
                          void Haptics.selectionAsync().catch(() => {});
                          props.onOpenInNewTab(entry.url);
                          props.onClose();
                        }
                      }}
                    >
                      <Pressable
                        accessibilityRole="button"
                        onPress={() => {
                          void Haptics.selectionAsync().catch(() => {});
                          props.onOpen(entry.url);
                          props.onClose();
                        }}
                        className={cn(
                          "min-h-12 flex-row items-center gap-3 px-3.5 py-2 active:bg-subtle",
                          index > 0 && "border-t border-border-subtle",
                        )}
                      >
                        <SiteBadge url={entry.url} size={30} radius={8} />
                        <View className="min-w-0 flex-1">
                          <AppText
                            className="text-sm font-t3-medium text-foreground"
                            numberOfLines={1}
                          >
                            {title}
                          </AppText>
                          {showHost ? (
                            <AppText className="text-xs text-foreground-muted" numberOfLines={1}>
                              {host}
                            </AppText>
                          ) : null}
                        </View>
                        <AppText className="text-2xs text-foreground-muted">
                          {new Date(entry.lastVisitedAt).toLocaleTimeString([], {
                            hour: "numeric",
                            minute: "2-digit",
                          })}
                        </AppText>
                        <SymbolView
                          name="chevron.right"
                          size={11}
                          tintColorClassName="accent-icon-muted"
                          type="monochrome"
                        />
                      </Pressable>
                    </Menu>
                  );
                })}
              </View>
            </View>
          ))
        )}
      </ScrollView>
    </Animated.View>
  );
}
