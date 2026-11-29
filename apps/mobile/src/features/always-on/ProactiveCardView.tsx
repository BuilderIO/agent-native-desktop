import type { ProactiveCard, ProactiveCardAction } from "@t3tools/contracts";
import { useGT } from "gt-react-native";
import { View } from "react-native";

import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { PROACTIVE_CARD_SYMBOLS } from "./alwaysOnSymbols";

/**
 * What a bot shared. The card runs nothing itself: an action only sends its prompt into the bot's
 * chat, and the app button opens the app at the card's path.
 */
export function ProactiveCardView(props: {
  readonly card: ProactiveCard;
  /** The app's name when it is in this build's catalog; null hides the open button. */
  readonly appName: string | null;
  readonly onOpenApp?: (() => void) | undefined;
  readonly onAction?: ((action: ProactiveCardAction) => void) | undefined;
}) {
  const { card } = props;
  const gt = useGT();
  const showOpen =
    card.app !== undefined && props.appName !== null && props.onOpenApp !== undefined;
  const actions = props.onAction === undefined ? [] : (card.actions ?? []);
  return (
    <View
      accessibilityLabel={card.title}
      className="gap-3 rounded-2xl border border-border bg-card p-4"
    >
      <View className="flex-row items-start gap-3">
        <View className="pt-0.5">
          <SymbolView
            name={PROACTIVE_CARD_SYMBOLS[card.kind]}
            size={16}
            tintColorClassName="accent-icon-muted"
            type="monochrome"
          />
        </View>
        <View className="min-w-0 flex-1 gap-1">
          <View className="flex-row items-start justify-between gap-2">
            <Text className="min-w-0 flex-1 font-t3-medium text-base text-foreground">
              {card.title}
            </Text>
            {card.urgency === "time_sensitive" ? (
              <View className="rounded-md bg-warning px-2 py-0.5">
                <Text className="font-t3-medium text-2xs text-warning-foreground">
                  {gt("Time-sensitive")}
                </Text>
              </View>
            ) : null}
          </View>
          {card.summary.length > 0 ? (
            <Text className="text-sm text-foreground-secondary">{card.summary}</Text>
          ) : null}
          {card.details !== undefined && card.details.length > 0 ? (
            <View className="gap-1 pt-1">
              {card.details.map((detail) => (
                <View key={`${detail.label}:${detail.value}`} className="flex-row gap-3">
                  <Text className="text-sm text-foreground-muted">{detail.label}</Text>
                  <Text className="min-w-0 flex-1 text-sm text-foreground" numberOfLines={1}>
                    {detail.value}
                  </Text>
                </View>
              ))}
            </View>
          ) : null}
        </View>
      </View>
      {showOpen || actions.length > 0 ? (
        <View className="flex-row flex-wrap gap-2 pl-7">
          {showOpen ? (
            <Button
              tone="secondary"
              label={gt("Open {app}", { app: props.appName })}
              onPress={props.onOpenApp}
            />
          ) : null}
          {actions.map((action) => (
            <Button
              key={action.label}
              tone="text"
              label={action.label}
              onPress={() => props.onAction?.(action)}
            />
          ))}
        </View>
      ) : null}
    </View>
  );
}
