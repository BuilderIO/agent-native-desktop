import { useAppCardFeed } from "./useAppCardFeed";
import { useNavigation } from "@react-navigation/native";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { AlwaysOnFeedItemId, AlwaysOnState } from "@t3tools/contracts/alwaysOn";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { IconCheck, IconChevronLeft, IconChevronRight } from "@tabler/icons-react-native";
import { T, useGT } from "gt-react-native";
import { useState, type ReactNode } from "react";
import { Pressable, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { AppBar } from "../../components/ui/AppBar";
import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { ScreenScrollView } from "../../components/ui/ScreenScrollView";
import { useAlwaysOn } from "../../state/alwaysOn";
import { AppCardActions, AppCardView } from "./AppCardView";
import { LiveProactiveCard } from "./LiveProactiveCard";

type SnoozeLabel = "Later today" | "Tomorrow" | "Next week";

function snoozeTime(label: SnoozeLabel) {
  const date = new Date();
  date.setDate(date.getDate() + (label === "Tomorrow" ? 1 : label === "Next week" ? 7 : 0));
  if (label === "Later today") date.setHours(date.getHours() + 3);
  return date.toISOString();
}

export function AlwaysOnFeedScreen() {
  const gt = useGT();
  const { appCardsEnabled, environmentId, error, state } = useAlwaysOn();
  if (environmentId === null) return <DemoProactiveFeed />;
  return (
    <ProactiveFeedShell>
      {state === null ? (
        <Text className="px-4 py-5 text-sm text-foreground-muted">
          {error ?? gt`Waiting for the Assistant feed…`}
        </Text>
      ) : (
        <LiveProactiveFeed
          environmentId={environmentId}
          appCardsEnabled={appCardsEnabled}
          state={state}
        />
      )}
    </ProactiveFeedShell>
  );
}

function ProactiveFeedShell({ children }: { readonly children: ReactNode }) {
  const gt = useGT();
  const navigation = useNavigation();
  return (
    <View className="flex-1 bg-screen">
      <AppBar
        title={gt`Proactive feed`}
        guardBack
        onBack={() => {
          if (navigation.canGoBack()) navigation.goBack();
        }}
      />
      {children}
    </View>
  );
}

function LiveProactiveFeed({
  environmentId,
  appCardsEnabled,
  state,
}: {
  readonly environmentId: EnvironmentId;
  readonly appCardsEnabled: boolean;
  readonly state: AlwaysOnState;
}) {
  const insets = useSafeAreaInsets();
  const cards = state.feed.filter((item) => item.status === "delivered");
  const [selectedId, setSelectedId] = useState<AlwaysOnFeedItemId | null>(null);
  const index = Math.max(
    0,
    cards.findIndex((item) => item.id === selectedId),
  );
  const card = cards[index];
  return (
    <ScreenScrollView
      contentInsetAdjustmentBehavior="automatic"
      className="flex-1"
      contentContainerClassName="mx-auto w-full max-w-xl gap-4 px-4 pt-5"
      contentContainerStyle={{ paddingBottom: Math.max(insets.bottom, 20) + 24 }}
    >
      {card === undefined ? (
        <Text className="text-sm text-foreground-muted">
          <T>No updates yet</T>
        </Text>
      ) : (
        <>
          {cards.length > 1 ? (
            <ProactiveFeedPager
              index={index}
              count={cards.length}
              onSelect={(next) => setSelectedId(cards[next]?.id ?? null)}
            />
          ) : null}
          <LiveProactiveCard
            key={card.id}
            item={card}
            rules={state.autoHandlePatterns}
            threadRef={scopeThreadRef(environmentId, card.threadId)}
            appCardsEnabled={appCardsEnabled}
          />
        </>
      )}
    </ScreenScrollView>
  );
}

function DemoProactiveFeed() {
  const gt = useGT();
  const insets = useSafeAreaInsets();
  const { cards, dispatch } = useAppCardFeed();
  const [index, setIndex] = useState(0);
  const [editing, setEditing] = useState(false);
  const [showSnooze, setShowSnooze] = useState(false);
  const card = cards[index] ?? cards[0];
  const pending = cards.filter((entry) => entry.status === "pending").length;
  const finish = (status: "done" | "applied") => {
    if (card === undefined) return;
    dispatch({ type: status, id: card.id });
    setEditing(false);
    setShowSnooze(false);
    setIndex((current) => Math.min(current + 1, cards.length - 1));
  };
  const snooze = (label: SnoozeLabel) => {
    if (card === undefined) return;
    dispatch({ type: "snooze", id: card.id, until: snoozeTime(label) });
    setShowSnooze(false);
    setIndex((current) => Math.min(current + 1, cards.length - 1));
  };
  const updateDraft = (value: string) => {
    if (card === undefined) return;
    dispatch({ type: "draft", id: card.id, value });
  };

  return (
    <ProactiveFeedShell>
      {card === undefined ? null : (
        <ScreenScrollView
          contentInsetAdjustmentBehavior="automatic"
          showsVerticalScrollIndicator={false}
          className="flex-1"
          contentContainerClassName="mx-auto w-full max-w-xl gap-5 px-4 pt-5"
          contentContainerStyle={{ paddingBottom: Math.max(insets.bottom, 20) + 24 }}
        >
          <View className="gap-1">
            <Text className="font-t3-semibold text-2xl text-foreground">
              <T>Good afternoon</T>
            </Text>
            <Text className="text-sm text-foreground-muted">
              {gt`${{ count: pending }} items need your attention`}
            </Text>
          </View>
          <ProactiveFeedPager
            index={index}
            count={cards.length}
            onSelect={setIndex}
            app={card.app}
          />
          <AppCardView
            key={card.id}
            card={card}
            editable={editing}
            onDraftChange={updateDraft}
            onQuestionAnswer={() => finish("done")}
          />
          {card.status === "done" || card.status === "applied" ? (
            <View className="flex-row items-center justify-center gap-2 rounded-xl bg-subtle p-3">
              <IconCheck size={16} color="currentColor" />
              <Text className="text-sm text-foreground-secondary">
                {card.status === "done" ? gt`Done` : gt`Applied`}
              </Text>
            </View>
          ) : (
            <AppCardActions
              card={card}
              onPrimaryAction={() =>
                finish(card.primaryAction.kind === "apply" ? "applied" : "done")
              }
              onEdit={() => setEditing((value) => !value)}
              onSnooze={() => setShowSnooze((value) => !value)}
            />
          )}
          {showSnooze ? (
            <View className="gap-2 rounded-2xl border border-border bg-card p-3">
              <Text className="px-2 pb-1 font-t3-medium text-sm text-foreground">
                <T>Remind me</T>
              </Text>
              {(["Later today", "Tomorrow", "Next week"] as const).map((label) => (
                <Button
                  key={label}
                  label={
                    label === "Later today"
                      ? gt`Later today`
                      : label === "Tomorrow"
                        ? gt`Tomorrow`
                        : gt`Next week`
                  }
                  tone="secondary"
                  fullWidth
                  size="compact"
                  onPress={() => snooze(label)}
                />
              ))}
            </View>
          ) : null}
          <Text className="text-center text-xs text-foreground-muted">
            <T>Sample cards are local drafts. Actions update this view only.</T>
          </Text>
        </ScreenScrollView>
      )}
    </ProactiveFeedShell>
  );
}

function ProactiveFeedPager({
  index,
  count,
  onSelect,
  app,
}: {
  readonly index: number;
  readonly count: number;
  readonly onSelect: (index: number) => void;
  readonly app?: string;
}) {
  const gt = useGT();
  return (
    <View className="flex-row items-center justify-between gap-2">
      <Text className="min-w-0 flex-1 text-xs text-foreground-muted">
        {app === undefined
          ? gt`${{ index: index + 1 }} of ${{ count }}`
          : gt`${{ app }} · ${{ index: index + 1 }} of ${{ count }}`}
      </Text>
      <View className="flex-row gap-2">
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={gt`Previous card`}
          disabled={index === 0}
          onPress={() => onSelect(index - 1)}
          className="size-11 items-center justify-center rounded-full bg-subtle disabled:opacity-40"
        >
          <IconChevronLeft size={18} color="currentColor" />
        </Pressable>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={gt`Next card`}
          disabled={index >= count - 1}
          onPress={() => onSelect(index + 1)}
          className="size-11 items-center justify-center rounded-full bg-subtle disabled:opacity-40"
        >
          <IconChevronRight size={18} color="currentColor" />
        </Pressable>
      </View>
    </View>
  );
}
