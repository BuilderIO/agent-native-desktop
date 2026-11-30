import { CommandId, MessageId, type AlwaysOnFeedItem } from "@t3tools/contracts";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { alwaysOnBotDisplayName } from "@t3tools/shared/alwaysOnPolicy";
import { useNavigation } from "@react-navigation/native";
import { T, useGT } from "gt-react-native";
import { Pressable, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { RelativeTime } from "../../components/RelativeTime";
import { AppBar } from "../../components/ui/AppBar";
import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { EmptyState } from "../../components/ui/EmptyState";
import { ScreenScrollView } from "../../components/ui/ScreenScrollView";
import { makeQueuedMessageMetadata } from "../../lib/commandMetadata";
import { useAlwaysOn, useAlwaysOnCommands } from "../../state/alwaysOn";
import { enqueueThreadOutboxMessage } from "../../state/thread-outbox";
import { useReadyApps } from "../workspace-apps/mobileApps";
import { ALWAYS_ON_BOT_SYMBOLS } from "./alwaysOnSymbols";
import { openCardApp, resolveCardAppUrl } from "./openCardApp";
import { ProactiveCardView } from "./ProactiveCardView";
import { useOpenAlwaysOnChat } from "./useAlwaysOnChat";

export function AlwaysOnFeedScreen() {
  const gt = useGT();
  const navigation = useNavigation();
  const insets = useSafeAreaInsets();
  const alwaysOn = useAlwaysOn();
  const commands = useAlwaysOnCommands();
  const { environmentId, state } = alwaysOn;
  const unread = state?.unreadCount ?? 0;
  return (
    <View className="flex-1 bg-screen">
      <AppBar
        title={gt("Updates")}
        guardBack
        onBack={() => {
          if (navigation.canGoBack()) navigation.goBack();
        }}
        actions={
          environmentId !== null && unread > 0
            ? [
                {
                  accessibilityLabel: gt("Mark all read"),
                  icon: "checkmark.circle",
                  onPress: () =>
                    void commands.feedAction({ environmentId, input: { action: "read" } }),
                },
              ]
            : []
        }
      />
      {state === null ? (
        <EmptyState
          variant="plain"
          title={alwaysOn.error === null ? gt("Loading updates…") : gt("Could not load updates")}
          detail={alwaysOn.error ?? gt("One moment.")}
        />
      ) : state.feed.length === 0 ? (
        <EmptyState
          variant="plain"
          title={gt("Nothing yet")}
          detail={gt("Cards your bots share show up here.")}
        />
      ) : (
        <ScreenScrollView
          contentInsetAdjustmentBehavior="automatic"
          showsVerticalScrollIndicator={false}
          className="flex-1"
          contentContainerClassName="gap-5 px-4 pt-3"
          contentContainerStyle={{ paddingBottom: Math.max(insets.bottom, 18) + 18 }}
        >
          {state.feed.map((item) => (
            <FeedEntry key={item.id} item={item} />
          ))}
        </ScreenScrollView>
      )}
    </View>
  );
}

function FeedEntry(props: { readonly item: AlwaysOnFeedItem }) {
  const { item } = props;
  const gt = useGT();
  const alwaysOn = useAlwaysOn();
  const commands = useAlwaysOnCommands();
  const apps = useReadyApps();
  const { environmentId } = alwaysOn;
  const { openThread } = useOpenAlwaysOnChat(environmentId);
  const bot = alwaysOn.state?.bots.find((candidate) => candidate.id === item.botId) ?? null;
  const app =
    item.card.app === undefined
      ? undefined
      : apps.find((candidate) => candidate.app === item.card.app?.appId);
  const canOpenApp =
    alwaysOn.appCardsEnabled && app !== undefined && resolveCardAppUrl(item.card) !== null;
  const markRead = () => {
    if (environmentId === null || item.readAt !== null) return;
    void commands.feedAction({ environmentId, input: { itemId: item.id, action: "read" } });
  };
  return (
    <ProactiveCardView
      card={item.card}
      metadata={
        <View className="min-h-6 flex-row items-center gap-2">
          {bot === null ? null : (
            <SymbolView
              name={bot.isDefault ? "star.fill" : ALWAYS_ON_BOT_SYMBOLS[bot.icon]}
              size={14}
              tintColorClassName={bot.isDefault ? "accent-warning-foreground" : "accent-icon-muted"}
              type="monochrome"
            />
          )}
          <Text className="min-w-0 shrink text-xs text-foreground-muted" numberOfLines={1}>
            {bot === null
              ? gt("Deleted bot")
              : alwaysOnBotDisplayName(bot, alwaysOn.state?.bots.length ?? 1, {
                  assistant: gt("Assistant"),
                  mainAssistant: gt("Main assistant"),
                })}
          </Text>
          <Text className="text-xs text-foreground-muted">·</Text>
          <Text className="text-xs text-foreground-muted">
            <RelativeTime timestamp={item.createdAt} />
          </Text>
          {item.readAt === null ? (
            <View accessibilityLabel={gt("Unread")} className="size-1.5 rounded-full bg-primary" />
          ) : null}
          <View className="ml-auto flex-row items-center gap-3">
            <Pressable
              accessibilityRole="button"
              hitSlop={8}
              onPress={() => {
                markRead();
                openThread(item.threadId);
              }}
              className="active:opacity-70"
            >
              <Text className="font-t3-medium text-xs text-foreground">
                <T>Open chat</T>
              </Text>
            </Pressable>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={gt("Dismiss")}
              hitSlop={10}
              onPress={() => {
                if (environmentId === null) return;
                void commands.feedAction({
                  environmentId,
                  input: { itemId: item.id, action: "dismiss" },
                });
              }}
              className="active:opacity-70"
            >
              <SymbolView
                name="xmark"
                size={12}
                tintColorClassName="accent-icon-muted"
                type="monochrome"
              />
            </Pressable>
          </View>
        </View>
      }
      appName={canOpenApp ? (app?.name ?? null) : null}
      onOpenApp={
        canOpenApp && environmentId !== null
          ? () => {
              markRead();
              openCardApp(item.card, scopeThreadRef(environmentId, item.threadId));
              openThread(item.threadId);
            }
          : undefined
      }
      onAction={(action) => {
        if (environmentId === null) return;
        markRead();
        const metadata = makeQueuedMessageMetadata();
        void enqueueThreadOutboxMessage({
          environmentId,
          threadId: item.threadId,
          messageId: MessageId.make(metadata.messageId),
          commandId: CommandId.make(metadata.commandId),
          text: action.prompt,
          attachments: [],
          dispatchMode: "queue",
          createdAt: metadata.createdAt,
        }).then(() => openThread(item.threadId));
      }}
    />
  );
}
