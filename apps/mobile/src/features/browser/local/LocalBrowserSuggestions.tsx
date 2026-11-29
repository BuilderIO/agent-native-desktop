import { displayHost, type OmniboxSuggestion } from "@t3tools/shared/browserLibrary";
import * as Haptics from "expo-haptics";
import { T, useGT, Var } from "gt-react-native";
import { Pressable, ScrollView, View } from "react-native";

import { SymbolView } from "../../../components/ui/AppSymbol";
import { AppText } from "../../../components/ui/AppText";
import { cn } from "../../../lib/cn";
import { SiteBadge } from "./SiteBadge";
import { SUGGESTED_SITES, looksLikeDirectUrl } from "./siteIdentity";

/**
 * Safari-grade omnibox suggestions overlay: tight vertical rhythm, instant Go/Search top row,
 * Title Case iOS headers, deduplicated subtitles, and native text-only Switch action.
 */
export function LocalBrowserSuggestions(props: {
  readonly query?: string;
  readonly topInset?: number;
  readonly suggestions: ReadonlyArray<OmniboxSuggestion>;
  readonly onPick: (suggestion: OmniboxSuggestion) => void;
  readonly onSubmitQuery?: (query: string) => void;
}) {
  const gt = useGT();
  const trimmed = (props.query ?? "").trim();
  const lower = trimmed.toLowerCase();
  const directUrl = looksLikeDirectUrl(trimmed);
  const tabs = props.suggestions.filter((entry) => entry.kind === "tab");
  const rest = props.suggestions.filter((entry) => entry.kind !== "tab");
  const seenHosts = new Set(props.suggestions.map((entry) => displayHost(entry.url)));
  const quickMatches =
    lower.length > 0
      ? SUGGESTED_SITES.filter(
          (site) =>
            !seenHosts.has(displayHost(site.url)) &&
            (site.title.toLowerCase().includes(lower) || site.url.toLowerCase().includes(lower)),
        )
      : [];

  return (
    <ScrollView
      className="absolute inset-0 z-20 bg-screen"
      keyboardShouldPersistTaps="handled"
      showsVerticalScrollIndicator={false}
      contentContainerStyle={{
        paddingTop: (props.topInset ?? 0) + 10,
        paddingHorizontal: 16,
        paddingBottom: 28,
        gap: 12,
      }}
    >
      {/* Primary instant Go / Search action row */}
      {trimmed.length > 0 && props.onSubmitQuery ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={
            directUrl
              ? gt("Go to {address}", { address: trimmed })
              : gt("Search for {query}", { query: trimmed })
          }
          onPress={() => {
            void Haptics.selectionAsync().catch(() => {});
            props.onSubmitQuery?.(trimmed);
          }}
          className="min-h-12 flex-row items-center gap-3 rounded-2xl border border-border bg-card px-3.5 py-2 active:bg-subtle"
        >
          <View className="size-8 items-center justify-center rounded-xl bg-primary/15">
            <SymbolView
              name={directUrl ? "globe" : "magnifyingglass"}
              size={15}
              tintColorClassName="accent-primary"
              type="monochrome"
            />
          </View>
          <View className="min-w-0 flex-1">
            <AppText className="text-sm font-t3-medium text-foreground" numberOfLines={1}>
              {directUrl ? (
                <T>
                  Go to <Var>{trimmed}</Var>
                </T>
              ) : (
                <T>
                  Search “<Var>{trimmed}</Var>”
                </T>
              )}
            </AppText>
          </View>
          <SymbolView
            name="arrow.up.right"
            size={13}
            tintColorClassName="accent-icon-muted"
            type="monochrome"
          />
        </Pressable>
      ) : null}

      {/* Open tabs section */}
      {tabs.length > 0 ? (
        <View className="gap-1.5">
          <AppText className="px-1 text-[13px] font-t3-bold text-foreground-muted">
            <T>Switch to Tab</T>
          </AppText>
          <View className="overflow-hidden rounded-2xl border border-border bg-card">
            {tabs.map((suggestion, index) => {
              const host = displayHost(suggestion.url);
              const title = suggestion.title.trim() || host;
              const showHost = title.toLowerCase() !== host.toLowerCase();
              return (
                <Pressable
                  key={`tab:${suggestion.url}`}
                  accessibilityRole="button"
                  accessibilityLabel={gt("Switch to tab {title}", {
                    title: suggestion.title || suggestion.url,
                  })}
                  onPress={() => {
                    void Haptics.selectionAsync().catch(() => {});
                    props.onPick(suggestion);
                  }}
                  className={cn(
                    "min-h-12 flex-row items-center gap-3 px-3.5 py-2 active:bg-subtle",
                    index > 0 && "border-t border-border-subtle",
                  )}
                >
                  <SiteBadge url={suggestion.url} size={30} radius={8} />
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
                  <AppText className="text-xs font-t3-medium text-primary">
                    <T>Switch</T>
                  </AppText>
                </Pressable>
              );
            })}
          </View>
        </View>
      ) : null}

      {/* Bookmarks & History matches */}
      {rest.length > 0 ? (
        <View className="gap-1.5">
          <AppText className="px-1 text-[13px] font-t3-bold text-foreground-muted">
            <T>Bookmarks & History</T>
          </AppText>
          <View className="overflow-hidden rounded-2xl border border-border bg-card">
            {rest.map((suggestion, index) => {
              const host = displayHost(suggestion.url);
              const title = suggestion.title.trim() || host;
              const showHost = title.toLowerCase() !== host.toLowerCase();
              return (
                <Pressable
                  key={`${suggestion.kind}:${suggestion.url}`}
                  accessibilityRole="button"
                  accessibilityLabel={suggestion.title || suggestion.url}
                  onPress={() => {
                    void Haptics.selectionAsync().catch(() => {});
                    props.onPick(suggestion);
                  }}
                  className={cn(
                    "min-h-12 flex-row items-center gap-3 px-3.5 py-2 active:bg-subtle",
                    index > 0 && "border-t border-border-subtle",
                  )}
                >
                  <SiteBadge url={suggestion.url} size={30} radius={8} />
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
                    name={suggestion.kind === "bookmark" ? "star.fill" : "clock"}
                    size={13}
                    tintColorClassName={
                      suggestion.kind === "bookmark" ? "accent-primary" : "accent-icon-muted"
                    }
                    type="monochrome"
                  />
                </Pressable>
              );
            })}
          </View>
        </View>
      ) : null}

      {/* Quick Access matches */}
      {quickMatches.length > 0 ? (
        <View className="gap-1.5">
          <AppText className="px-1 text-[13px] font-t3-bold text-foreground-muted">
            <T>Quick Access</T>
          </AppText>
          <View className="overflow-hidden rounded-2xl border border-border bg-card">
            {quickMatches.map((site, index) => (
              <Pressable
                key={`quick:${site.url}`}
                accessibilityRole="button"
                accessibilityLabel={site.title}
                onPress={() => {
                  void Haptics.selectionAsync().catch(() => {});
                  props.onSubmitQuery?.(site.url);
                }}
                className={cn(
                  "min-h-12 flex-row items-center gap-3 px-3.5 py-2 active:bg-subtle",
                  index > 0 && "border-t border-border-subtle",
                )}
              >
                <SiteBadge url={site.url} size={30} radius={8} />
                <View className="min-w-0 flex-1">
                  <AppText className="text-sm font-t3-medium text-foreground" numberOfLines={1}>
                    {site.title}
                  </AppText>
                  <AppText className="text-xs text-foreground-muted" numberOfLines={1}>
                    {displayHost(site.url)}
                  </AppText>
                </View>
                <SymbolView
                  name="arrow.up.right"
                  size={13}
                  tintColorClassName="accent-icon-muted"
                  type="monochrome"
                />
              </Pressable>
            ))}
          </View>
        </View>
      ) : null}
    </ScrollView>
  );
}
