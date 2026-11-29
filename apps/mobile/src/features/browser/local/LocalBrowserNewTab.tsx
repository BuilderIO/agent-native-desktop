import {
  displayHost,
  topSites,
  type BrowserBookmark,
  type BrowserHistoryEntry,
} from "@t3tools/shared/browserLibrary";
import { T } from "gt-react-native";
import { Pressable, ScrollView, View } from "react-native";

import { SymbolView } from "../../../components/ui/AppSymbol";
import { AppText } from "../../../components/ui/AppText";

const siteLabel = (url: string, title: string) => title.trim() || displayHost(url);

/** A new tab: the sites visited most, then the bookmarks. Empty until the browser has a history. */
export function LocalBrowserNewTab(props: {
  readonly topInset: number;
  readonly bookmarks: ReadonlyArray<BrowserBookmark>;
  readonly history: ReadonlyArray<BrowserHistoryEntry>;
  readonly onOpen: (url: string) => void;
}) {
  const sites = topSites(props.history, props.history[0]?.lastVisitedAt ?? 0);
  return (
    <ScrollView
      className="flex-1"
      keyboardShouldPersistTaps="handled"
      contentContainerClassName="gap-6 px-4 pb-24"
      contentContainerStyle={{ paddingTop: props.topInset + 16 }}
    >
      {sites.length > 0 ? (
        <View className="gap-3">
          <AppText className="text-xs font-t3-bold uppercase text-foreground-muted">
            <T>Top sites</T>
          </AppText>
          <View className="flex-row flex-wrap gap-x-3 gap-y-4">
            {sites.map((site) => (
              <Pressable
                key={site.url}
                accessibilityRole="button"
                accessibilityLabel={siteLabel(site.url, site.title)}
                onPress={() => props.onOpen(site.url)}
                className="w-[72px] items-center gap-1.5 active:opacity-75"
              >
                <View className="size-14 items-center justify-center rounded-2xl border border-border bg-card">
                  <AppText className="text-xl font-t3-bold uppercase text-foreground">
                    {displayHost(site.url).charAt(0)}
                  </AppText>
                </View>
                <AppText className="text-2xs font-t3-medium text-foreground" numberOfLines={1}>
                  {displayHost(site.url)}
                </AppText>
              </Pressable>
            ))}
          </View>
        </View>
      ) : null}
      {props.bookmarks.length > 0 ? (
        <View className="gap-2">
          <AppText className="text-xs font-t3-bold uppercase text-foreground-muted">
            <T>Bookmarks</T>
          </AppText>
          <View className="overflow-hidden rounded-2xl border border-border bg-card">
            {props.bookmarks.map((bookmark, index) => (
              <Pressable
                key={bookmark.id}
                accessibilityRole="button"
                onPress={() => props.onOpen(bookmark.url)}
                className={`min-h-12 flex-row items-center gap-3 px-4 py-2 active:opacity-75 ${
                  index === 0 ? "" : "border-t border-border-subtle"
                }`}
              >
                <SymbolView name="star.fill" size={14} tintColorClassName="accent-icon-muted" />
                <View className="min-w-0 flex-1">
                  <AppText className="text-sm font-t3-medium text-foreground" numberOfLines={1}>
                    {siteLabel(bookmark.url, bookmark.title)}
                  </AppText>
                  <AppText className="text-xs text-foreground-muted" numberOfLines={1}>
                    {displayHost(bookmark.url)}
                  </AppText>
                </View>
              </Pressable>
            ))}
          </View>
        </View>
      ) : null}
    </ScrollView>
  );
}
