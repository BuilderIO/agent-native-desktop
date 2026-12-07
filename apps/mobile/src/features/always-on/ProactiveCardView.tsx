import type { ProactiveCard, ProactiveCardAction } from "@t3tools/contracts";
import { isWorkflowSuggestion } from "@t3tools/shared/workflowDiscovery";
import { useGT } from "gt-react-native";
import type { ReactNode } from "react";
import { Pressable, View } from "react-native";

import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text, AppTextInput as TextInput } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { Menu } from "../../components/ui/Menu";
import { PROACTIVE_CARD_SYMBOLS } from "./alwaysOnSymbols";

/**
 * What a bot shared. The card runs nothing itself: an action only sends its prompt into the bot's
 * chat, and the app button opens the app at the card's path.
 */
export function ProactiveCardView(props: {
  readonly card: ProactiveCard;
  /** The app's name when it is in this build's catalog; null hides the open button. */
  readonly appName: string | null;
  readonly connectionAction?: ((label: string) => (() => void) | undefined) | undefined;
  readonly metadata?: ReactNode;
  readonly inlinePreview?: ReactNode;
  /** The app speaks for the card, so it drops its box, title and badge. */
  readonly chromeless?: boolean | undefined;
  /** The agent's own message already introduces the card. */
  readonly hasLead?: boolean | undefined;
  readonly actionFooter?: ReactNode;
  readonly trailingAction?: ReactNode;
  readonly actionsDisabled?: boolean | undefined;
  readonly onOpenApp?: (() => void) | undefined;
  readonly onAction?: ((action: ProactiveCardAction, index: number) => void) | undefined;
}) {
  const { card } = props;
  const gt = useGT();
  const workflow = isWorkflowSuggestion(card.dedupeKey);
  const showOpen =
    card.app !== undefined && props.appName !== null && props.onOpenApp !== undefined;
  const actions = props.onAction === undefined ? [] : (card.actions ?? []);
  const overflow = actions.slice(2);
  return (
    <View
      accessibilityLabel={card.title}
      className={props.chromeless ? "gap-2" : "gap-3 rounded-2xl border border-border bg-card p-4"}
    >
      {props.metadata}
      {props.chromeless ? (
        props.hasLead ? null : (
          <Text className="text-base text-foreground">{card.summary || card.title}</Text>
        )
      ) : (
        <>
          <View className="flex-row items-start justify-between gap-2">
            <Text className="min-w-0 flex-1 font-t3-semibold text-base text-foreground">
              {card.title}
            </Text>
            {card.urgency === "time_sensitive" ? (
              <View className="rounded-md bg-warning px-2 py-0.5">
                <Text className="font-t3-medium text-2xs text-warning-foreground">
                  {gt("Time-sensitive")}
                </Text>
              </View>
            ) : card.kind !== "note" ? (
              <SymbolView
                name={PROACTIVE_CARD_SYMBOLS[card.kind]}
                size={16}
                tintColorClassName="accent-icon-muted"
                type="monochrome"
              />
            ) : null}
          </View>
          {card.summary.length > 0 ? (
            <Text className="text-sm text-foreground-secondary">{card.summary}</Text>
          ) : null}
        </>
      )}
      {card.details !== undefined && card.details.length > 0 ? (
        <View
          className={props.chromeless ? "gap-2.5" : "gap-2.5 border-t border-border-subtle pt-3"}
        >
          {card.details.map((detail) => {
            const isSlackDraft =
              card.kind === "slack_watch" && detail.label.toLowerCase() === "draft reply";
            if (props.inlinePreview && isSlackDraft) return null;
            const connect = props.connectionAction?.(detail.label);
            return (
              <View key={`${detail.label}:${detail.value}`} className="flex-row items-center gap-2">
                <View className="min-w-0 flex-1 gap-0.5">
                  <Text className="font-t3-medium text-sm text-foreground">{detail.label}</Text>
                  {isSlackDraft ? (
                    <TextInput
                      accessibilityLabel={gt("Draft")}
                      defaultValue={detail.value}
                      multiline
                      textAlignVertical="top"
                      className="min-h-20 rounded-xl border border-border bg-card p-3 text-sm text-foreground"
                    />
                  ) : (
                    <Text className="text-sm text-foreground-secondary">{detail.value}</Text>
                  )}
                </View>
                {connect === undefined ? null : (
                  <Button
                    tone="secondary"
                    size="compact"
                    label={gt("Connect")}
                    accessibilityLabel={gt("Connect {app}", { app: detail.label })}
                    onPress={connect}
                  />
                )}
              </View>
            );
          })}
        </View>
      ) : null}
      {props.inlinePreview}
      {showOpen || actions.length > 0 ? (
        <View className="flex-row flex-wrap gap-2">
          {showOpen ? (
            <Button
              tone="secondary"
              size="compact"
              label={gt("Open {app}", { app: props.appName })}
              onPress={props.onOpenApp}
            />
          ) : null}
          {actions.slice(0, 2).map((action, index) => (
            <Button
              key={action.label}
              tone="secondary"
              size="compact"
              label={
                workflow
                  ? action.label === "Create Filter"
                    ? gt("Create Filter")
                    : gt("Turn into Routine")
                  : action.label
              }
              disabled={props.actionsDisabled}
              onPress={() => props.onAction?.(action, index)}
            />
          ))}
          {props.trailingAction}
          {overflow.length > 0 ? (
            <View style={{ marginLeft: "auto" }}>
              <Menu
                title={gt("More actions")}
                actions={overflow.map((action, index) => ({
                  id: String(index),
                  title: action.label,
                  attributes: { disabled: props.actionsDisabled === true },
                }))}
                onPressAction={({ nativeEvent }) => {
                  const index = Number(nativeEvent.event);
                  const action = overflow[index];
                  if (action && !props.actionsDisabled) props.onAction?.(action, index + 2);
                }}
              >
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={gt("More actions")}
                  className="size-11 items-center justify-center rounded-full active:bg-subtle"
                >
                  <SymbolView name="ellipsis" size={18} tintColorClassName="accent-icon-muted" />
                </Pressable>
              </Menu>
            </View>
          ) : null}
        </View>
      ) : null}
      {props.actionFooter}
    </View>
  );
}
