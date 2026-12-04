import type { AppCardSpec, ProactiveCard, ScopedThreadRef } from "@t3tools/contracts";
import { alwaysOnConnectionDestination } from "@t3tools/shared/alwaysOnPolicy";

import { useReadyApps } from "../workspace-apps/mobileApps";
import { openAlwaysOnApp, openCardApp, resolveCardAppUrl } from "./openCardApp";
import { ProactiveCardView } from "./ProactiveCardView";
import { AppCardView } from "./AppCardView";
import { Button } from "../../components/ui/Button";
import { View } from "react-native";

export function TimelineProactiveCard(props: {
  readonly card: ProactiveCard;
  readonly appCard?: AppCardSpec | undefined;
  readonly onAppCardAction?: (() => void) | undefined;
  readonly onAppCardDraftChange?: ((value: string) => void) | undefined;
  readonly onAppCardQuestionAnswer?: ((value: string, note: string) => void) | undefined;
  readonly threadRef: ScopedThreadRef;
  readonly welcomeCard?: boolean | undefined;
  readonly hasInlineApp?: boolean | undefined;
  readonly appCardsEnabled: boolean;
  readonly onSendPrompt?: ((prompt: string) => void) | undefined;
}) {
  const { card, onSendPrompt } = props;
  const apps = useReadyApps();
  const app = apps.find((entry) => entry.app === card.app?.appId);
  const appName =
    props.appCardsEnabled && !props.hasInlineApp && resolveCardAppUrl(card) !== null
      ? app?.name
      : undefined;
  if (props.appCard !== undefined) {
    return (
      <View className="gap-3">
        <AppCardView
          card={props.appCard}
          editable
          onDraftChange={props.onAppCardDraftChange}
          onQuestionAnswer={props.onAppCardQuestionAnswer}
        />
        {props.onAppCardAction === undefined ? null : (
          <Button
            label={props.appCard.primaryAction.label}
            tone="primary"
            fullWidth
            onPress={props.onAppCardAction}
          />
        )}
      </View>
    );
  }
  return (
    <ProactiveCardView
      card={card}
      connectionAction={
        props.welcomeCard
          ? (label) => {
              const destination = alwaysOnConnectionDestination(label);
              return destination !== null && apps.some((app) => app.app === destination.appId)
                ? () => openAlwaysOnApp(destination, props.threadRef)
                : undefined;
            }
          : undefined
      }
      appName={appName ?? null}
      onOpenApp={appName === undefined ? undefined : () => openCardApp(card, props.threadRef)}
      onAction={onSendPrompt === undefined ? undefined : (action) => onSendPrompt(action.prompt)}
    />
  );
}
