import { displayHost, type OmniboxSuggestion } from "@t3tools/shared/browserLibrary";
import { useGT } from "gt-react-native";
import { Pressable, ScrollView, View } from "react-native";

import { SymbolView, type AppSymbolName } from "../../../components/ui/AppSymbol";
import { AppText } from "../../../components/ui/AppText";

const ICONS: Record<OmniboxSuggestion["kind"], AppSymbolName> = {
  tab: "square.on.square",
  bookmark: "star.fill",
  history: "clock",
};

/** What the address field matches while it is being typed in: open tabs, bookmarks, history. */
export function LocalBrowserSuggestions(props: {
  readonly topInset: number;
  readonly suggestions: ReadonlyArray<OmniboxSuggestion>;
  readonly onPick: (suggestion: OmniboxSuggestion) => void;
}) {
  const gt = useGT();
  return (
    <ScrollView
      className="absolute inset-0 bg-sheet-solid"
      keyboardShouldPersistTaps="handled"
      contentContainerStyle={{ paddingTop: props.topInset + 8, paddingBottom: 24 }}
    >
      {props.suggestions.map((suggestion) => (
        <Pressable
          key={`${suggestion.kind}:${suggestion.url}`}
          accessibilityRole="button"
          accessibilityLabel={
            suggestion.kind === "tab"
              ? gt("Switch to tab {title}", { title: suggestion.title || suggestion.url })
              : suggestion.title || suggestion.url
          }
          onPress={() => props.onPick(suggestion)}
          className="min-h-12 flex-row items-center gap-3 px-4 py-2 active:bg-subtle"
        >
          <SymbolView
            name={ICONS[suggestion.kind]}
            size={15}
            tintColorClassName="accent-icon-muted"
          />
          <View className="min-w-0 flex-1">
            <AppText className="text-sm font-t3-medium text-foreground" numberOfLines={1}>
              {suggestion.title || displayHost(suggestion.url)}
            </AppText>
            <AppText className="text-xs text-foreground-muted" numberOfLines={1}>
              {displayHost(suggestion.url)}
            </AppText>
          </View>
        </Pressable>
      ))}
    </ScrollView>
  );
}
