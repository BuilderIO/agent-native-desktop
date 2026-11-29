import {
  displayHost,
  topSites,
  type BrowserBookmark,
  type BrowserHistoryEntry,
} from "@t3tools/shared/browserLibrary";
import * as Haptics from "expo-haptics";
import { T, useGT } from "gt-react-native";
import { Pressable, ScrollView, View, useWindowDimensions } from "react-native";

import { SymbolView } from "../../../components/ui/AppSymbol";
import { AppText } from "../../../components/ui/AppText";
import { Menu } from "../../../components/ui/Menu";
import { cn } from "../../../lib/cn";
import type { BrowserLibrarySection } from "./LocalBrowserLibrarySheet";
import { SiteBadge } from "./SiteBadge";
import { SUGGESTED_SITES, siteLabel } from "./siteIdentity";

/**
 * Safari iOS 26 Start Page: balanced vertical rhythm, Title Case iOS typography, Favorites
 * squircle grid, Frequently Visited, Recent History card, and Bookmarks/History quick pills.
 */
export function LocalBrowserNewTab(props: {
  readonly topInset?: number;
  readonly bookmarks: ReadonlyArray<BrowserBookmark>;
  readonly history: ReadonlyArray<BrowserHistoryEntry>;
  readonly onOpen: (url: string) => void;
  readonly onOpenInNewTab?: (url: string) => void;
  readonly onRemoveBookmark?: (id: string) => void;
  readonly onOpenLibrary?: (section: BrowserLibrarySection) => void;
  readonly onFocusAddress?: () => void;
}) {
  const gt = useGT();
  const { width: windowWidth } = useWindowDimensions();
  const isWide = windowWidth >= 600;
  const tileWidth = isWide ? "16.6667%" : "25%";

  const hasBookmarks = props.bookmarks.length > 0;
  const hasHistory = props.history.length > 0;
  const favoriteItems = hasBookmarks
    ? props.bookmarks.slice(0, 8).map((bookmark) => ({
        key: bookmark.id,
        bookmarkId: bookmark.id,
        url: bookmark.url,
        title: siteLabel(bookmark.url, bookmark.title),
      }))
    : SUGGESTED_SITES.map((site) => ({
        key: site.url,
        bookmarkId: null as string | null,
        url: site.url,
        title: site.title,
      }));
  // Deduplicate Frequently Visited against shown Quick Access / Favorites by host so we never repeat the same sites.
  const shownHosts = new Set(favoriteItems.map((entry) => displayHost(entry.url)));
  const frequent = topSites(props.history, 12)
    .filter((site) => !shownHosts.has(displayHost(site.url)))
    .slice(0, 8);
  const recent = props.history.slice(0, 5);

  return (
    <ScrollView
      className="flex-1"
      keyboardDismissMode="on-drag"
      showsVerticalScrollIndicator={false}
      contentContainerStyle={{
        flexGrow: 1,
        justifyContent: !hasHistory && !hasBookmarks ? "center" : "flex-start",
        paddingTop: (props.topInset ?? 0) + 18,
        paddingHorizontal: 18,
        paddingBottom: 32,
      }}
    >
      <View
        className="gap-6"
        style={isWide ? { width: "100%", maxWidth: 560, alignSelf: "center" } : undefined}
      >
        {/* Start Page heading + quick search trigger when fresh */}
        {!hasHistory && !hasBookmarks ? (
          <View className="items-center gap-2 pb-1">
            <AppText className="text-2xl font-t3-bold text-foreground">
              <T>Start Page</T>
            </AppText>
            {props.onFocusAddress ? (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={gt("Search or enter website")}
                onPress={() => {
                  void Haptics.selectionAsync().catch(() => {});
                  props.onFocusAddress?.();
                }}
                className="mt-1 w-full flex-row items-center gap-2.5 rounded-2xl border border-border bg-card px-4 py-3 active:opacity-75"
              >
                <SymbolView
                  name="magnifyingglass"
                  size={15}
                  tintColorClassName="accent-icon-muted"
                  type="monochrome"
                />
                <AppText className="text-sm text-foreground-muted">
                  <T>Search or enter website</T>
                </AppText>
              </Pressable>
            ) : null}
          </View>
        ) : null}

        {/* Favorites / Quick Access squircle grid */}
        <View className="gap-2.5">
          <View className="flex-row items-center justify-between px-0.5">
            <AppText className="text-[13px] font-t3-bold text-foreground-muted">
              {hasBookmarks ? <T>Favorites</T> : <T>Quick Access</T>}
            </AppText>
            {props.bookmarks.length > 8 && props.onOpenLibrary ? (
              <Pressable
                accessibilityRole="button"
                hitSlop={8}
                onPress={() => props.onOpenLibrary?.("bookmarks")}
              >
                <AppText className="text-xs font-t3-medium text-primary">
                  <T>Show all</T>
                </AppText>
              </Pressable>
            ) : null}
          </View>
          <View className="-mx-1.5 flex-row flex-wrap">
            {favoriteItems.map((item) => (
              <View key={item.key} style={{ width: tileWidth }} className="items-center py-1.5">
                <Menu
                  shouldOpenOnLongPress
                  actions={[
                    ...(props.onOpenInNewTab
                      ? [{ id: "new-tab", title: gt("Open in new tab"), image: "plus" }]
                      : []),
                    ...(item.bookmarkId && props.onRemoveBookmark
                      ? [
                          {
                            id: "remove",
                            title: gt("Remove bookmark"),
                            image: "trash",
                            attributes: { destructive: true as const },
                          },
                        ]
                      : []),
                  ]}
                  onPressAction={({ nativeEvent }) => {
                    void Haptics.selectionAsync().catch(() => {});
                    if (nativeEvent.event === "new-tab") props.onOpenInNewTab?.(item.url);
                    else if (nativeEvent.event === "remove" && item.bookmarkId) {
                      props.onRemoveBookmark?.(item.bookmarkId);
                    }
                  }}
                >
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={item.title}
                    onPress={() => {
                      void Haptics.selectionAsync().catch(() => {});
                      props.onOpen(item.url);
                    }}
                    className="w-full items-center gap-1.5 px-1 active:opacity-75"
                  >
                    <View
                      className="size-14 overflow-hidden border border-border/60"
                      style={{ borderRadius: 16, borderCurve: "continuous" }}
                    >
                      <SiteBadge url={item.url} size={56} radius={16} />
                    </View>
                    <AppText
                      className="text-center text-2xs font-t3-medium text-foreground"
                      numberOfLines={1}
                    >
                      {item.title}
                    </AppText>
                  </Pressable>
                </Menu>
              </View>
            ))}
          </View>
        </View>

        {/* Library quick-access pills */}
        {props.onOpenLibrary ? (
          <View className="flex-row items-center gap-2.5">
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={gt("Bookmarks")}
              onPress={() => {
                void Haptics.selectionAsync().catch(() => {});
                props.onOpenLibrary?.("bookmarks");
              }}
              className="flex-1 flex-row items-center justify-center gap-2 rounded-2xl border border-border bg-card py-2.5 active:opacity-75"
            >
              <SymbolView
                name="star.fill"
                size={13}
                tintColorClassName="accent-primary"
                type="monochrome"
              />
              <AppText className="text-xs font-t3-bold text-foreground">
                <T>Bookmarks</T>
              </AppText>
              {props.bookmarks.length > 0 ? (
                <View className="rounded-full bg-subtle px-1.5 py-0.5">
                  <AppText className="text-2xs font-t3-medium text-foreground-muted">
                    {props.bookmarks.length}
                  </AppText>
                </View>
              ) : null}
            </Pressable>

            <Pressable
              accessibilityRole="button"
              accessibilityLabel={gt("History")}
              onPress={() => {
                void Haptics.selectionAsync().catch(() => {});
                props.onOpenLibrary?.("history");
              }}
              className="flex-1 flex-row items-center justify-center gap-2 rounded-2xl border border-border bg-card py-2.5 active:opacity-75"
            >
              <SymbolView
                name="clock"
                size={13}
                tintColorClassName="accent-icon"
                type="monochrome"
              />
              <AppText className="text-xs font-t3-bold text-foreground">
                <T>History</T>
              </AppText>
              {props.history.length > 0 ? (
                <View className="rounded-full bg-subtle px-1.5 py-0.5">
                  <AppText className="text-2xs font-t3-medium text-foreground-muted">
                    {props.history.length}
                  </AppText>
                </View>
              ) : null}
            </Pressable>
          </View>
        ) : null}

        {/* Frequently Visited */}
        {frequent.length > 0 ? (
          <View className="gap-2.5">
            <AppText className="px-0.5 text-[13px] font-t3-bold text-foreground-muted">
              <T>Frequently Visited</T>
            </AppText>
            <View className="-mx-1.5 flex-row flex-wrap">
              {frequent.map((site) => (
                <View key={site.url} style={{ width: tileWidth }} className="items-center py-1.5">
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={siteLabel(site.url, site.title)}
                    onPress={() => {
                      void Haptics.selectionAsync().catch(() => {});
                      props.onOpen(site.url);
                    }}
                    className="w-full items-center gap-1.5 px-1 active:opacity-75"
                  >
                    <View
                      className="size-14 overflow-hidden border border-border/60"
                      style={{ borderRadius: 16, borderCurve: "continuous" }}
                    >
                      <SiteBadge url={site.url} size={56} radius={16} />
                    </View>
                    <AppText
                      className="text-center text-2xs font-t3-medium text-foreground"
                      numberOfLines={1}
                    >
                      {siteLabel(site.url, site.title)}
                    </AppText>
                  </Pressable>
                </View>
              ))}
            </View>
          </View>
        ) : null}

        {/* Recent History Card */}
        {recent.length > 0 ? (
          <View className="gap-2">
            <View className="flex-row items-center justify-between px-0.5">
              <AppText className="text-[13px] font-t3-bold text-foreground-muted">
                <T>Recent</T>
              </AppText>
              {props.onOpenLibrary ? (
                <Pressable
                  accessibilityRole="button"
                  hitSlop={8}
                  onPress={() => {
                    void Haptics.selectionAsync().catch(() => {});
                    props.onOpenLibrary?.("history");
                  }}
                >
                  <AppText className="text-xs font-t3-medium text-primary">
                    <T>Show all</T>
                  </AppText>
                </Pressable>
              ) : null}
            </View>
            <View className="overflow-hidden rounded-2xl border border-border bg-card">
              {recent.map((entry, index) => {
                const title = siteLabel(entry.url, entry.title);
                const host = displayHost(entry.url);
                const showHost = title.toLowerCase() !== host.toLowerCase();
                return (
                  <Pressable
                    key={entry.url}
                    accessibilityRole="button"
                    onPress={() => {
                      void Haptics.selectionAsync().catch(() => {});
                      props.onOpen(entry.url);
                    }}
                    className={cn(
                      "min-h-12 flex-row items-center gap-3 px-3.5 py-2 active:bg-subtle",
                      index > 0 && "border-t border-border-subtle",
                    )}
                  >
                    <SiteBadge url={entry.url} size={30} radius={8} />
                    <View className="min-w-0 flex-1">
                      <AppText className="text-sm font-t3-medium text-foreground" numberOfLines={1}>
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
                );
              })}
            </View>
          </View>
        ) : null}
      </View>
    </ScrollView>
  );
}
