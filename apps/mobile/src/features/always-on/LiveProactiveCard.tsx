import { useAtomValue } from "@effect/atom-react";
import { isWorkflowSuggestion } from "@t3tools/shared/workflowDiscovery";
import type {
  AlwaysOnFeedItem,
  AlwaysOnFeedItemId,
  AlwaysOnState,
} from "@t3tools/contracts/alwaysOn";

import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { TimelineProactiveCard, type TimelineProactiveCardProps } from "./TimelineProactiveCard";

export function LiveProactiveCard(
  props: Pick<
    TimelineProactiveCardProps,
    "threadRef" | "appCardsEnabled" | "hasInlineApp" | "hasLead"
  > & {
    readonly item: AlwaysOnFeedItem;
    readonly rules: AlwaysOnState["autoHandlePatterns"];
  },
) {
  const { item, rules, threadRef, appCardsEnabled, hasInlineApp, hasLead } = props;
  const { environmentId } = threadRef;
  const canOperate = useAtomValue(
    serverEnvironment.alwaysOnFeedAction.permissionAtom(environmentId, { action: "accept" }),
  );
  const canGraduate = useAtomValue(
    serverEnvironment.alwaysOnFeedAction.permissionAtom(environmentId, { action: "graduate" }),
  );
  const canRevoke = useAtomValue(
    serverEnvironment.alwaysOnFeedAction.permissionAtom(environmentId, { action: "revoke" }),
  );
  const feedAction = useAtomCommand(serverEnvironment.alwaysOnFeedAction);
  return (
    <TimelineProactiveCard
      card={item.card}
      feedItem={item}
      threadRef={threadRef}
      appCardsEnabled={appCardsEnabled}
      hasInlineApp={hasInlineApp}
      hasLead={hasLead}
      canGraduate={canGraduate}
      canRevokeAutoHandle={canRevoke && rules?.some((rule) => rule.key === item.pattern?.key)}
      onFeedAction={
        canOperate && rules !== undefined
          ? (input) => feedAction({ environmentId, input })
          : undefined
      }
    />
  );
}

export function LiveTimelineProactiveCard(
  props: TimelineProactiveCardProps & { readonly feedItemId: AlwaysOnFeedItemId },
) {
  const { feedItemId, threadRef, welcomeCard } = props;
  const { data: state } = useEnvironmentQuery(
    serverEnvironment.alwaysOnLive({ environmentId: threadRef.environmentId, input: {} }),
  );
  const item = state?.feed.find(
    (entry) => entry.id === feedItemId && entry.threadId === threadRef.threadId,
  );
  if (welcomeCard || (state !== null && state.autoHandlePatterns === undefined)) {
    return <TimelineProactiveCard {...props} />;
  }
  if (item === undefined && state != null && isWorkflowSuggestion(props.card.dedupeKey))
    return null;
  if (item === undefined || state?.autoHandlePatterns === undefined) {
    return <TimelineProactiveCard {...props} onSendPrompt={undefined} />;
  }
  if (item.status === "dismissed") return null;
  return <LiveProactiveCard {...props} item={item} rules={state.autoHandlePatterns} />;
}
