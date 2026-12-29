import type {
  AlwaysOnFeedActionInput,
  AlwaysOnFeedItem,
  ProactiveCard,
} from "@t3tools/contracts/alwaysOn";
import type { AppCardSpec } from "@t3tools/contracts/appCard";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import {
  alwaysOnConnectionDestination,
  isSlackThreadPath,
  previewsAppInline,
} from "@t3tools/shared/alwaysOnPolicy";

import { useReadyApps } from "../workspace-apps/mobileApps";
import { openAlwaysOnApp, openCardApp, resolveCardAppUrl } from "./openCardApp";
import { ProactiveCardView } from "./ProactiveCardView";
import { AppCardView, InlineAppPreview } from "./AppCardView";
import { Button } from "../../components/ui/Button";
import { AppText as Text } from "../../components/ui/AppText";
import { useGT } from "gt-react-native";
import { useState } from "react";
import { View } from "react-native";

export interface TimelineProactiveCardProps {
  readonly card: ProactiveCard;
  readonly appCard?: AppCardSpec | undefined;
  readonly onAppCardAction?: (() => void) | undefined;
  readonly onAppCardDraftChange?: ((value: string) => void) | undefined;
  readonly onAppCardQuestionAnswer?: ((value: string, note: string) => void) | undefined;
  readonly threadRef: ScopedThreadRef;
  readonly welcomeCard?: boolean | undefined;
  readonly hasInlineApp?: boolean | undefined;
  readonly hasLead?: boolean | undefined;
  readonly appCardsEnabled: boolean;
  readonly onSendPrompt?: ((prompt: string) => void) | undefined;
  readonly feedItem?: AlwaysOnFeedItem | undefined;
  readonly canGraduate?: boolean | undefined;
  readonly canRevokeAutoHandle?: boolean | undefined;
  readonly onFeedAction?: ((input: AlwaysOnFeedActionInput) => Promise<unknown>) | undefined;
}

export function TimelineProactiveCard(props: TimelineProactiveCardProps) {
  const gt = useGT();
  const { card, onSendPrompt, appCard, feedItem, onFeedAction } = props;
  const [busy, setBusy] = useState(false);
  const apps = useReadyApps();
  const app = apps.find((entry) => entry.app === card.app?.appId);
  const appName =
    props.appCardsEnabled && !props.hasInlineApp && resolveCardAppUrl(card) !== null
      ? app?.name
      : undefined;
  const previewUrl = appName && previewsAppInline(card) ? resolveCardAppUrl(card) : null;
  const runFeedAction = async (input: AlwaysOnFeedActionInput) => {
    if (onFeedAction === undefined || busy) return;
    setBusy(true);
    await onFeedAction(input);
    setBusy(false);
  };
  const itemId = feedItem?.id;
  const accepted = feedItem?.acceptedActionIndex !== undefined;
  const canAccept =
    feedItem?.status === "delivered" &&
    !accepted &&
    onFeedAction !== undefined &&
    !props.welcomeCard;
  if (appCard !== undefined) {
    const slackApp =
      appCard.cardKind === "slack_reply" && isSlackThreadPath(appCard.expandPath)
        ? apps.find((entry) => entry.app === appCard.app || entry.name === appCard.app)
        : undefined;
    const destination = slackApp ? { appId: slackApp.app, path: appCard.expandPath } : undefined;
    const embedUrl = destination ? resolveCardAppUrl({ ...card, app: destination }) : null;
    const liveApp = embedUrl !== null || appCard.embedCardUrl !== undefined;
    return (
      <View className={liveApp ? "gap-2" : "gap-3"}>
        <AppCardView
          card={
            embedUrl && !appCard.embedCardUrl ? { ...appCard, embedCardUrl: embedUrl } : appCard
          }
          editable
          hasLead={props.hasLead}
          onDraftChange={props.onAppCardDraftChange}
          onQuestionAnswer={props.onAppCardQuestionAnswer}
        />
        <View className="flex-row flex-wrap gap-2">
          {destination && liveApp ? (
            <Button
              label={gt`Open ${{ app: appCard.app }}`}
              size="compact"
              onPress={() => openAlwaysOnApp(destination, props.threadRef)}
            />
          ) : null}
          {props.onAppCardAction === undefined ? null : (
            <Button
              label={appCard.primaryAction.label}
              tone={liveApp ? "secondary" : "primary"}
              size={liveApp ? "compact" : "default"}
              fullWidth={!liveApp}
              onPress={props.onAppCardAction}
            />
          )}
        </View>
      </View>
    );
  }
  if (feedItem?.autoHandled) {
    const patternKey = feedItem.pattern?.key;
    return (
      <View className="flex-row flex-wrap items-center gap-2 rounded-2xl border border-border bg-card px-4 py-3">
        <View className="min-w-36 flex-1 gap-1">
          <Text className="font-t3-medium text-sm text-foreground">{card.title}</Text>
          <Text className="text-xs text-foreground-muted">{gt`Auto-handled`}</Text>
        </View>
        {props.canRevokeAutoHandle && patternKey !== undefined && onFeedAction !== undefined ? (
          <Button
            label={gt`Ask me next time`}
            tone="text"
            size="compact"
            disabled={busy}
            onPress={() => void runFeedAction({ action: "revoke", patternKey })}
          />
        ) : null}
      </View>
    );
  }
  const graduation =
    itemId !== undefined &&
    feedItem?.canGraduateToAutonomous === true &&
    props.canGraduate &&
    onFeedAction !== undefined;
  return (
    <ProactiveCardView
      card={card}
      inlinePreview={
        previewUrl ? <InlineAppPreview src={previewUrl} height={card.height} /> : undefined
      }
      chromeless={previewUrl !== null || props.hasInlineApp === true}
      hasLead={props.hasLead}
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
      actionsDisabled={busy}
      onAction={
        canAccept && itemId !== undefined
          ? (_action, actionIndex) => void runFeedAction({ action: "accept", itemId, actionIndex })
          : onSendPrompt === undefined || feedItem !== undefined
            ? undefined
            : (action) => onSendPrompt(action.prompt)
      }
      trailingAction={
        canAccept && itemId !== undefined && (card.actions?.length ?? 0) > 0 ? (
          <Button
            label={gt`Dismiss`}
            tone="text"
            size="compact"
            disabled={busy}
            onPress={() => void runFeedAction({ action: "dismiss", itemId })}
          />
        ) : undefined
      }
      actionFooter={
        graduation ? (
          <View className={previewUrl ? "gap-1" : "gap-1 border-t border-border-subtle pt-2"}>
            {feedItem?.pattern === undefined ? null : (
              <Text className="text-xs text-foreground-muted">{feedItem.pattern.label}</Text>
            )}
            <View className="flex-row flex-wrap gap-2">
              <Button
                label={gt`Auto-handle similar`}
                tone="secondary"
                size="compact"
                disabled={busy}
                onPress={() => void runFeedAction({ action: "graduate", itemId })}
              />
              <Button
                label={gt`Not now`}
                tone="text"
                size="compact"
                disabled={busy}
                onPress={() => void runFeedAction({ action: "decline", itemId })}
              />
            </View>
          </View>
        ) : undefined
      }
    />
  );
}
