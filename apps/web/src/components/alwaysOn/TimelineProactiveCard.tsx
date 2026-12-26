import {
  alwaysOnConnectionDestination,
  ALWAYS_ON_DEFAULT_THREAD_ID,
  isSafeAlwaysOnAppPath,
  isSlackThreadPath,
  previewsAppInline,
} from "@t3tools/shared/alwaysOnPolicy";
import {
  matchWorkspaceAppLink,
  resolveWorkspaceAppPath,
} from "@t3tools/contracts/workspaceAppPath";
import { type AlwaysOnFeedItemId, type ProactiveCard } from "@t3tools/contracts/alwaysOn";
import { type AppCardSpec } from "@t3tools/contracts/appCard";
import { type ScopedThreadRef } from "@t3tools/contracts/environment";
import { showWorkspaceAppBesideChat, useWorkspaceAppEntries } from "@agent-native/shell";
import { useGT, useMessages } from "gt-react";
import { type ComponentProps, use } from "react";

import { resolveOriginAppLabel } from "../../lib/originAppLabel";
import { usePrimarySettings } from "../../hooks/useSettings";
import { useAlwaysOnStateForEnvironment } from "../../state/alwaysOn";
import { toastManager } from "../ui/toast";
import { mcpAppFullscreenSupported } from "../chat/McpAppFrame";
import { TimelineRowCtx } from "../chat/timelineRowContext";
import { useWorkspaceAppLauncher } from "../chat/workspaceAppLauncher";
import { ProactiveCardView } from "./ProactiveCardView";
import { FeedProactiveCardView } from "./FeedProactiveCardView";
import { isWorkflowSuggestion } from "@t3tools/shared/workflowDiscovery";
import { starterSuggestions } from "./assistantSuggestions.logic";
import {
  connectedServices,
  serviceForLabel,
  useAlwaysOnConnections,
} from "./useAlwaysOnConnections";
import { AppCardView } from "../appCards/AppCardView";
import { CardAppPreview } from "../appCards/InlineAppPreview";

/** A card a bot shared, in the chat that shared it. Actions and the app open from here. */
export function TimelineProactiveCard({
  card,
  feedItemId,
  appCard,
  onAppCardAction,
  onAppCardDraftChange,
  welcomeCard,
  hasInlineApp,
  hasLead,
}: {
  readonly card: ProactiveCard;
  readonly feedItemId?: AlwaysOnFeedItemId | undefined;
  readonly appCard?: AppCardSpec | undefined;
  readonly onAppCardAction?: (() => void) | undefined;
  readonly onAppCardDraftChange?: ((value: string) => void) | undefined;
  readonly welcomeCard?: boolean | undefined;
  readonly hasInlineApp?: boolean | undefined;
  readonly hasLead?: boolean | undefined;
}) {
  const gt = useGT();
  const m = useMessages();
  const timeline = use(TimelineRowCtx);
  const entries = useWorkspaceAppEntries();
  const launcher = useWorkspaceAppLauncher();
  const appCardsEnabled = usePrimarySettings((settings) => settings.alwaysOnAppCardsEnabled);
  const entry = card.app === undefined ? null : resolveOriginAppLabel(entries, card.app.appId);
  const appCardEntry = appCard
    ? (resolveOriginAppLabel(entries, appCard.app) ??
      entries.find(
        (candidate) => candidate.displayName.toLowerCase() === appCard.app.trim().toLowerCase(),
      ) ??
      (appCard.embedCardUrl
        ? (matchWorkspaceAppLink(appCard.embedCardUrl, entries, (candidate) => ({
            id: candidate.appId,
            url: candidate.url,
          }))?.app ?? null)
        : null))
    : null;
  const environmentId = timeline.threadRef?.environmentId;
  const canOpen =
    appCardsEnabled &&
    !(hasInlineApp && mcpAppFullscreenSupported) &&
    entry !== null &&
    launcher !== null &&
    card.app !== undefined &&
    isSafeAlwaysOnAppPath(card.app.path);
  const openTarget = () => {
    if (!canOpen || !entry || !launcher || !card.app) return;
    launcher.openApp(entry, card.app.path, timeline.threadRef ?? undefined);
  };
  const send = timeline.onSendAppMessage;
  const connections = useAlwaysOnConnections(
    welcomeCard ? (timeline.threadRef?.environmentId ?? null) : null,
  );
  const starters = welcomeCard
    ? starterSuggestions(
        connectedServices(connections),
        timeline.threadRef?.threadId === ALWAYS_ON_DEFAULT_THREAD_ID,
      )
    : [];
  const shownCard =
    starters.length === 0
      ? card
      : {
          ...card,
          actions: starters.map((starter) => ({
            label: m(starter.label),
            prompt: m(starter.prompt),
          })),
        };
  if (appCard !== undefined) {
    const previewSrc =
      appCard.embedCardUrl ??
      (appCardEntry && appCard.cardKind === "slack_reply" && isSlackThreadPath(appCard.expandPath)
        ? resolveWorkspaceAppPath(appCardEntry.url, appCard.expandPath)
        : null);
    const openAppCardTarget = () => {
      if (!appCardEntry || !launcher || !isSafeAlwaysOnAppPath(appCard.expandPath)) return;
      launcher.openApp(appCardEntry, appCard.expandPath, timeline.threadRef ?? undefined);
    };
    return (
      <div className="px-1 py-0.5">
        <AppCardView
          card={appCard}
          hasLead={hasLead}
          editable
          onPrimaryAction={() => {
            openAppCardTarget();
            onAppCardAction?.();
            timeline.onScrollToEnd?.();
          }}
          onDraftChange={onAppCardDraftChange}
          onExpand={openAppCardTarget}
          inlinePreview={
            previewSrc && appCardEntry ? (
              <CardAppPreview entry={appCardEntry} src={previewSrc} environmentId={environmentId} />
            ) : undefined
          }
        />
      </div>
    );
  }
  return (
    <div className="px-1 py-0.5">
      <TimelineFeedCard
        feedItemId={welcomeCard ? undefined : feedItemId}
        threadRef={timeline.threadRef}
        onAccepted={() => {
          openTarget();
          timeline.onScrollToEnd?.();
        }}
        card={shownCard}
        chromeless={hasInlineApp || undefined}
        hasLead={hasLead}
        reason={shownCard.reason}
        isConnected={(label) => {
          const service = serviceForLabel(label);
          return service !== null && connections?.[service] === "connected";
        }}
        connectionAction={
          welcomeCard
            ? (label) => {
                const destination = alwaysOnConnectionDestination(label);
                if (destination === null) return undefined;
                const app = resolveOriginAppLabel(entries, destination.appId);
                if (app === null || (!window.desktopBridge && launcher === null)) return undefined;
                return () => {
                  if (window.desktopBridge) {
                    const reportFailure = () => {
                      toastManager.add({ type: "error", title: gt`Could not open the link` });
                    };
                    void showWorkspaceAppBesideChat(
                      app,
                      resolveWorkspaceAppPath(app.url, destination.path),
                    ).then((opened) => {
                      if (!opened) reportFailure();
                    }, reportFailure);
                  } else {
                    launcher?.openApp(app, destination.path);
                  }
                };
              }
            : undefined
        }
        appName={canOpen ? entry.displayName : null}
        onOpenApp={canOpen ? openTarget : undefined}
        inlinePreview={
          canOpen && card.app && previewsAppInline(card) ? (
            <CardAppPreview
              entry={entry}
              src={resolveWorkspaceAppPath(entry.url, card.app.path)}
              environmentId={environmentId}
              height={card.height}
            />
          ) : undefined
        }
        onAction={
          send === undefined
            ? undefined
            : (action) => {
                timeline.onScrollToEnd?.();
                openTarget();
                send(action.prompt, timeline.threadRef ?? undefined).catch((cause: unknown) =>
                  toastManager.add({
                    type: "error",
                    title: gt`Could not send`,
                    description: cause instanceof Error ? cause.message : undefined,
                  }),
                );
              }
        }
      />
    </div>
  );
}

function TimelineFeedCard({
  feedItemId,
  threadRef,
  onAccepted,
  card,
  onAction,
  ...props
}: ComponentProps<typeof ProactiveCardView> & {
  readonly feedItemId: AlwaysOnFeedItemId | undefined;
  readonly threadRef: ScopedThreadRef | null;
  readonly onAccepted: () => void;
}) {
  const environmentId = feedItemId === undefined ? null : (threadRef?.environmentId ?? null);
  const { data, error } = useAlwaysOnStateForEnvironment(environmentId);
  if (environmentId === null) {
    return <ProactiveCardView {...props} card={card} onAction={onAction} />;
  }
  const rules = data?.autoHandlePatterns;
  const item = data?.feed.find(
    (candidate) => candidate.id === feedItemId && candidate.threadId === threadRef?.threadId,
  );
  if (item === undefined && data != null && isWorkflowSuggestion(card.dedupeKey)) return null;
  if (rules === undefined || item === undefined) {
    const legacy = data !== null && rules === undefined && error === null;
    return <ProactiveCardView {...props} card={card} onAction={legacy ? onAction : undefined} />;
  }
  return (
    <FeedProactiveCardView
      {...props}
      item={item}
      environmentId={environmentId}
      ruleActive={rules.some((rule) => rule.key === item.pattern?.key)}
      onAccepted={onAccepted}
    />
  );
}
