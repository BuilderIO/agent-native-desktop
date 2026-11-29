import * as Haptics from "expo-haptics";
import { useGT } from "gt-react-native";
import { Pressable, TextInput, View } from "react-native";
import Animated, { FadeInUp, FadeOutUp, ReduceMotion } from "react-native-reanimated";

import { SymbolView } from "../../../components/ui/AppSymbol";
import { AppText } from "../../../components/ui/AppText";
import { useAppearancePreferences } from "../../settings/appearance/AppearancePreferencesProvider";

/** Inline Safari-style Find-in-Page bar sliding directly beneath the browser address bar. */
export function LocalBrowserFindBar(props: {
  readonly query: string;
  readonly activeIndex: number;
  readonly totalMatches: number;
  readonly onChangeQuery: (value: string) => void;
  readonly onNext: () => void;
  readonly onPrevious: () => void;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const { themeVariables } = useAppearancePreferences();
  const hasQuery = props.query.trim().length > 0;
  const counter = !hasQuery
    ? ""
    : props.totalMatches === 0
      ? "0/0"
      : `${props.activeIndex + 1}/${props.totalMatches}`;

  return (
    <Animated.View
      entering={FadeInUp.duration(160).reduceMotion(ReduceMotion.System)}
      exiting={FadeOutUp.duration(120).reduceMotion(ReduceMotion.System)}
      className="flex-row items-center gap-1.5 border-b border-border-subtle bg-sheet px-3 py-2"
    >
      <View className="h-9 min-w-0 flex-1 flex-row items-center gap-2 rounded-full border border-border bg-card px-3">
        <SymbolView
          name="magnifyingglass"
          size={13}
          tintColorClassName="accent-icon-muted"
          type="monochrome"
        />
        <TextInput
          autoFocus
          accessibilityLabel={gt("Find on page")}
          value={props.query}
          onChangeText={props.onChangeQuery}
          onSubmitEditing={props.onNext}
          placeholder={gt("Find on page")}
          placeholderTextColor={themeVariables["--color-foreground-muted"]}
          returnKeyType="search"
          autoCapitalize="none"
          autoCorrect={false}
          className="h-9 min-w-0 flex-1 font-sans text-sm text-foreground"
        />
        {counter ? (
          <AppText className="text-2xs font-t3-medium text-foreground-muted">{counter}</AppText>
        ) : null}
      </View>

      <Pressable
        accessibilityRole="button"
        accessibilityLabel={gt("Previous match")}
        disabled={props.totalMatches === 0}
        hitSlop={4}
        onPress={() => {
          void Haptics.selectionAsync().catch(() => {});
          props.onPrevious();
        }}
        className="size-9 items-center justify-center rounded-full active:bg-subtle"
        style={{ opacity: props.totalMatches === 0 ? 0.35 : 1 }}
      >
        <SymbolView
          name="chevron.up"
          size={14}
          tintColorClassName="accent-icon"
          type="monochrome"
        />
      </Pressable>

      <Pressable
        accessibilityRole="button"
        accessibilityLabel={gt("Next match")}
        disabled={props.totalMatches === 0}
        hitSlop={4}
        onPress={() => {
          void Haptics.selectionAsync().catch(() => {});
          props.onNext();
        }}
        className="size-9 items-center justify-center rounded-full active:bg-subtle"
        style={{ opacity: props.totalMatches === 0 ? 0.35 : 1 }}
      >
        <SymbolView
          name="chevron.down"
          size={14}
          tintColorClassName="accent-icon"
          type="monochrome"
        />
      </Pressable>

      <Pressable
        accessibilityRole="button"
        accessibilityLabel={gt("Done")}
        hitSlop={4}
        onPress={() => {
          void Haptics.selectionAsync().catch(() => {});
          props.onClose();
        }}
        className="h-9 items-center justify-center px-2 active:opacity-70"
      >
        <AppText className="text-sm font-t3-bold text-primary">{gt("Done")}</AppText>
      </Pressable>
    </Animated.View>
  );
}
