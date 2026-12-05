import { type AppCardSpec, type ProactiveCard, type ScopedThreadRef } from "@t3tools/contracts";
import {
  alwaysOnConnectionDestination,
  slackThreadPreviewPath,
} from "@t3tools/shared/alwaysOnPolicy";

import { useReadyApps } from "../workspace-apps/mobileApps";
import { openAlwaysOnApp, openCardApp, resolveCardAppUrl } from "./openCardApp";
import { ProactiveCardView } from "./ProactiveCardView";
import { AppCardView, InlineAppPreview } from "./AppCardView";
import { Button } from "../../components/ui/Button";
import { useGT } from "gt-react-native";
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
  const gt = useGT();
  const { card, onSendPrompt, appCard } = props;
  const apps = useReadyApps();
  const app = apps.find((entry) => entry.app === card.app?.appId);
  const appName =
    props.appCardsEnabled && !props.hasInlineApp && resolveCardAppUrl(card) !== null
      ? app?.name
      : undefined;
  const previewPath =
    appName && card.kind === "slack_watch" && card.app
      ? slackThreadPreviewPath(card.app.path)
      : null;
  const previewUrl = previewPath ? resolveCardAppUrl(card, previewPath) : null;
  if (appCard !== undefined) {
    const slackApp =
      appCard.cardKind === "slack_reply"
        ? apps.find((entry) => entry.app === appCard.app || entry.name === appCard.app)
        : undefined;
    const destination = slackApp ? { appId: slackApp.app, path: appCard.expandPath } : undefined;
    const inlinePath = slackApp ? slackThreadPreviewPath(appCard.expandPath) : null;
    const embedUrl =
      inlinePath && destination
        ? resolveCardAppUrl({ ...card, app: destination }, inlinePath)
        : null;
    return (
      <View className="gap-3">
        <AppCardView
          card={
            embedUrl && !appCard.embedCardUrl ? { ...appCard, embedCardUrl: embedUrl } : appCard
          }
          editable
          onDraftChange={props.onAppCardDraftChange}
          onQuestionAnswer={props.onAppCardQuestionAnswer}
        />
        {destination && (embedUrl || appCard.embedCardUrl) ? (
          <Button
            label={gt("Open {app}", { app: appCard.app })}
            size="compact"
            onPress={() => openAlwaysOnApp(destination, props.threadRef)}
          />
        ) : null}
        {props.onAppCardAction === undefined ? null : (
          <Button
            label={appCard.primaryAction.label}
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
      inlinePreview={previewUrl ? <InlineAppPreview src={previewUrl} /> : undefined}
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
