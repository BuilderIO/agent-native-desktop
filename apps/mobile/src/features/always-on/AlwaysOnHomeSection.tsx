import { AuthSettingsWriteScope, type AlwaysOnBot } from "@t3tools/contracts";
import * as Haptics from "expo-haptics";
import { useNavigation } from "@react-navigation/native";
import { useGT } from "gt-react-native";
import { Alert, Pressable, ScrollView, View } from "react-native";

import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { cn } from "../../lib/cn";
import { defaultAlwaysOnBot, unreadCountForBot, useAlwaysOn } from "../../state/alwaysOn";
import { useEnvironmentsWithScope } from "../../state/session";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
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

/** The Agent pinned above the chats, whatever state its machine is in: a missing Agent says why. */
function AgentCard(props: {
  readonly title: string;
  readonly note: string | null;
  readonly unread: number;
  readonly accessibilityLabel: string;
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
      className="min-h-16 flex-row items-center gap-3 rounded-2xl border border-border bg-card px-4 py-3 active:opacity-80"
    >
      <View className="size-10 items-center justify-center rounded-full bg-subtle">
        <SymbolView name="star.fill" size={18} tintColorClassName="accent-icon" type="monochrome" />
      </View>
      <View className="min-w-0 flex-1">
        <Text className="font-t3-bold text-base text-foreground" numberOfLines={1}>
          {props.title}
        </Text>
        {props.note === null ? null : (
          <Text className="text-xs text-foreground-muted" numberOfLines={2}>
            {props.note}
          </Text>
        )}
      </View>
      {props.unread > 0 ? (
        <View className="min-w-5 items-center rounded-full bg-primary px-1.5 py-0.5">
          <Text className="font-t3-bold text-2xs text-primary-foreground">{props.unread}</Text>
        </View>
      ) : null}
      <SymbolView
        name="chevron.right"
        size={14}
        tintColorClassName="accent-chevron"
        type="monochrome"
      />
    </Pressable>
  );
}

/** The Agent, then your own agents, above your chats, with the feed of what they shared. */
export function AlwaysOnHomeSection() {
  const gt = useGT();
  const navigation = useNavigation();
  const alwaysOn = useAlwaysOn();
  const { environmentId, state, status } = alwaysOn;
  const { openBot } = useOpenAlwaysOnChat(environmentId);
  const writable = useEnvironmentsWithScope(
    status.kind === "off" ? [{ environmentId: status.environmentId }] : [],
    AuthSettingsWriteScope,
  );
  const updateSettings = useAtomCommand(serverEnvironment.updateSettings, {
    label: "always-on settings update",
    reportFailure: true,
  });
  const defaultBot = state === null ? null : defaultAlwaysOnBot(state);

  if (status.kind === "none") return null;
  if (status.kind === "unsupported") {
    return (
      <View className="px-4 pb-3 pt-1">
        <AgentCard
          title={gt("Agent")}
          note={gt("Update {label} to use it.", { label: status.label })}
          unread={0}
          accessibilityLabel={gt("Agent, needs an update on {label}", { label: status.label })}
          onPress={() =>
            Alert.alert(
              gt("Update {label}", { label: status.label }),
              gt(
                "{label} runs an older Agent-Native that cannot run the Agent. Update Agent-Native on that computer, then reopen this screen.",
                { label: status.label },
              ),
            )
          }
        />
      </View>
    );
  }
  if (status.kind === "off") {
    const canTurnOn = writable.has(status.environmentId);
    return (
      <View className="px-4 pb-3 pt-1">
        <AgentCard
          title={gt("Agent")}
          note={
            canTurnOn
              ? gt("Off on {label}. Tap to turn it on.", { label: status.label })
              : gt("Off on {label}. Turn it on in Settings, Labs.", { label: status.label })
          }
          unread={0}
          accessibilityLabel={gt("Agent, off on {label}", { label: status.label })}
          onPress={() =>
            canTurnOn
              ? void updateSettings({
                  environmentId: status.environmentId,
                  input: { patch: { alwaysOnAgentEnabled: true } },
                })
              : Alert.alert(
                  gt("Agent is off"),
                  gt("Turn it on in Settings, Labs, on {label}.", { label: status.label }),
                )
          }
        />
      </View>
    );
  }
  if (alwaysOn.error !== null) {
    return (
      <View className="px-4 pb-3 pt-1">
        <AgentCard
          title={gt("Agent")}
          note={gt("Could not load. Tap to try again.")}
          unread={0}
          accessibilityLabel={gt("Agent, could not load")}
          onPress={alwaysOn.refresh}
        />
      </View>
    );
  }
  if (state === null) {
    return (
      <View className="px-4 pb-3 pt-1" accessibilityElementsHidden>
        <View className="h-16 rounded-2xl bg-subtle" />
      </View>
    );
  }
  if (state.bots.length === 0) return null;
  const others: ReadonlyArray<AlwaysOnBot> = state.bots.filter((bot) => bot.id !== defaultBot?.id);
  return (
    <View className="gap-2 pb-3 pt-1">
      {defaultBot === null ? null : (
        <View className="px-4">
          <AgentCard
            title={defaultBot.name}
            note={null}
            unread={unreadCountForBot(state, defaultBot.id)}
            accessibilityLabel={gt("Open {name}", { name: defaultBot.name })}
            onPress={() => void openBot(defaultBot)}
          />
        </View>
      )}
      {others.length > 0 || state.feed.length > 0 ? (
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          contentContainerClassName="gap-2 px-4"
          keyboardShouldPersistTaps="handled"
        >
          {others.map((bot) => (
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
      ) : null}
    </View>
  );
}
