import type { AlwaysOnBot } from "@t3tools/contracts";
import * as Haptics from "expo-haptics";
import { useNavigation } from "@react-navigation/native";
import { useGT } from "gt-react-native";
import { Pressable, ScrollView, View } from "react-native";

import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { cn } from "../../lib/cn";
import { defaultAlwaysOnBot, unreadCountForBot, useAlwaysOn } from "../../state/alwaysOn";
import { ALWAYS_ON_BOT_SYMBOLS } from "./alwaysOnSymbols";
import { useOpenAlwaysOnChat } from "./useAlwaysOnChat";

function Pill(props: {
  readonly label: string;
  readonly accessibilityLabel: string;
  readonly symbol: Parameters<typeof SymbolView>[0]["name"];
  readonly unread: number;
  readonly onPress: () => void;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={props.accessibilityLabel}
      onPress={() => {
        void Haptics.selectionAsync().catch(() => {});
        props.onPress();
      }}
      className="h-11 flex-row items-center gap-2 rounded-full border border-border bg-card px-4 active:opacity-80"
    >
      <SymbolView
        name={props.symbol}
        size={16}
        tintColorClassName="accent-icon-muted"
        type="monochrome"
      />
      <Text className="font-t3-medium text-sm text-foreground" numberOfLines={1}>
        {props.label}
      </Text>
      {props.unread > 0 ? (
        <View className={cn("min-w-5 items-center rounded-full bg-primary px-1.5 py-0.5")}>
          <Text className="font-t3-bold text-2xs text-primary-foreground">{props.unread}</Text>
        </View>
      ) : null}
    </Pressable>
  );
}

/** The assistant and your own bots above your chats, with the feed of what they shared. */
export function AlwaysOnHomeSection() {
  const gt = useGT();
  const navigation = useNavigation();
  const alwaysOn = useAlwaysOn();
  const { environmentId, state } = alwaysOn;
  const { openBot } = useOpenAlwaysOnChat(environmentId);
  if (environmentId === null || alwaysOn.error !== null) return null;
  if (state === null) {
    return (
      <View className="flex-row gap-2 px-4 pb-3 pt-1" accessibilityElementsHidden>
        <View className="h-11 w-32 rounded-full bg-subtle" />
        <View className="h-11 w-28 rounded-full bg-subtle" />
      </View>
    );
  }
  if (state.bots.length === 0) return null;
  const defaultBot = defaultAlwaysOnBot(state);
  const ordered: ReadonlyArray<AlwaysOnBot> =
    defaultBot === null
      ? state.bots
      : [defaultBot, ...state.bots.filter((bot) => bot.id !== defaultBot.id)];
  return (
    <ScrollView
      horizontal
      showsHorizontalScrollIndicator={false}
      contentContainerClassName="gap-2 px-4 pb-3 pt-1"
      keyboardShouldPersistTaps="handled"
    >
      {ordered.map((bot) => (
        <Pill
          key={bot.id}
          label={bot.name}
          accessibilityLabel={gt("Open {name}", { name: bot.name })}
          symbol={ALWAYS_ON_BOT_SYMBOLS[bot.icon]}
          unread={unreadCountForBot(state, bot.id)}
          onPress={() => void openBot(bot)}
        />
      ))}
      {state.feed.length > 0 ? (
        <Pill
          label={gt("Updates")}
          accessibilityLabel={gt("Open updates")}
          symbol="bell.badge"
          unread={state.unreadCount}
          onPress={() => navigation.navigate("AlwaysOnFeed")}
        />
      ) : null}
    </ScrollView>
  );
}
