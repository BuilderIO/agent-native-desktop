import type { ProactiveCard, ScopedThreadRef } from "@t3tools/contracts";

import { useReadyApps } from "../workspace-apps/mobileApps";
import { openCardApp, resolveCardAppUrl } from "./openCardApp";
import { ProactiveCardView } from "./ProactiveCardView";

export function TimelineProactiveCard(props: {
  readonly card: ProactiveCard;
  readonly threadRef: ScopedThreadRef;
  readonly appCardsEnabled: boolean;
  readonly onSendPrompt?: ((prompt: string) => void) | undefined;
}) {
  const { card, onSendPrompt } = props;
  const apps = useReadyApps();
  const app = apps.find((entry) => entry.app === card.app?.appId);
  const appName = props.appCardsEnabled && resolveCardAppUrl(card) !== null ? app?.name : undefined;
  return (
    <ProactiveCardView
      card={card}
      appName={appName ?? null}
      onOpenApp={appName === undefined ? undefined : () => openCardApp(card, props.threadRef)}
      onAction={onSendPrompt === undefined ? undefined : (action) => onSendPrompt(action.prompt)}
    />
  );
}
