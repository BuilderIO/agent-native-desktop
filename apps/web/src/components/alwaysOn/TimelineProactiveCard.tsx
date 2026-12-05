import {
  alwaysOnConnectionDestination,
  isSafeAlwaysOnAppPath,
  slackThreadPreviewPath,
} from "@t3tools/shared/alwaysOnPolicy";
import { resolveWorkspaceAppPath, type AppCardSpec, type ProactiveCard } from "@t3tools/contracts";
import { showWorkspaceAppBesideChat, useWorkspaceAppEntries } from "@agent-native/shell";
import { useGT, useMessages } from "gt-react";
import { use, useEffect, useState } from "react";

import { resolveOriginAppLabel } from "../../lib/originAppLabel";
import { usePrimarySettings } from "../../hooks/useSettings";
import { toastManager } from "../ui/toast";
import { mcpAppFullscreenSupported } from "../chat/McpAppFrame";
import { TimelineRowCtx } from "../chat/timelineRowContext";
import { useWorkspaceAppLauncher } from "../chat/workspaceAppLauncher";
import { ProactiveCardView } from "./ProactiveCardView";
import { starterSuggestions } from "./assistantSuggestions.logic";
import {
  connectedServices,
  serviceForLabel,
  useAlwaysOnConnections,
} from "./useAlwaysOnConnections";
import { AppCardView } from "../appCards/AppCardView";
import { InlineAppPreview } from "../appCards/InlineAppPreview";

/** A card a bot shared, in the chat that shared it. Actions and the app open from here. */
export function TimelineProactiveCard({
  card,
  appCard,
  onAppCardAction,
  onAppCardDraftChange,
  welcomeCard,
  hasInlineApp,
}: {
  readonly card: ProactiveCard;
  readonly appCard?: AppCardSpec | undefined;
  readonly onAppCardAction?: (() => void) | undefined;
  readonly onAppCardDraftChange?: ((value: string) => void) | undefined;
  readonly welcomeCard?: boolean | undefined;
  readonly hasInlineApp?: boolean | undefined;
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
      entries.find((candidate) => candidate.displayName === appCard.app) ??
      null)
    : null;
  const previewEntry = appCard === undefined ? entry : appCardEntry;
  const environmentId = timeline.threadRef?.environmentId;
  const partitionKey =
    window.desktopBridge && environmentId && previewEntry
      ? `${environmentId}:${previewEntry.profileId}`
      : null;
  const [previewConfig, setPreviewConfig] = useState<{ key: string; partition: string } | null>(
    null,
  );
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- loads the desktop-owned session partition for this app and environment while mounted.
  useEffect(() => {
    if (!partitionKey || !environmentId || !previewEntry) return;
    let cancelled = false;
    void window.desktopBridge?.preview
      ?.getPreviewConfig(environmentId, previewEntry.profileId)
      .then(
        ({ partition }) => {
          if (!cancelled) setPreviewConfig({ key: partitionKey, partition });
        },
        () => {
          if (!cancelled) setPreviewConfig(null);
        },
      );
    return () => {
      cancelled = true;
    };
  }, [partitionKey, environmentId, previewEntry]);
  const partition = previewConfig?.key === partitionKey ? previewConfig.partition : undefined;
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
  const slackPreviewPath =
    card.kind === "slack_watch" && card.app ? slackThreadPreviewPath(card.app.path) : null;
  const send = timeline.onSendAppMessage;
  const connections = useAlwaysOnConnections(
    welcomeCard ? (timeline.threadRef?.environmentId ?? null) : null,
  );
  const starters = welcomeCard ? starterSuggestions(connectedServices(connections)) : [];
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
    const previewPath =
      appCard.cardKind === "slack_reply" ? slackThreadPreviewPath(appCard.expandPath) : null;
    const openAppCardTarget = () => {
      if (!appCardEntry || !launcher || !isSafeAlwaysOnAppPath(appCard.expandPath)) return;
      launcher.openApp(appCardEntry, appCard.expandPath, timeline.threadRef ?? undefined);
    };
    return (
      <div className="px-1 py-0.5">
        <AppCardView
          card={appCard}
          editable
          onPrimaryAction={() => {
            openAppCardTarget();
            onAppCardAction?.();
            timeline.onScrollToEnd?.();
          }}
          onDraftChange={onAppCardDraftChange}
          onExpand={openAppCardTarget}
          partition={partition}
          inlinePreview={
            previewPath && appCardEntry && !appCard.embedCardUrl ? (
              <InlineAppPreview
                title={appCardEntry.displayName}
                src={resolveWorkspaceAppPath(appCardEntry.url, previewPath)}
                onPopOut={openAppCardTarget}
                partition={partition}
                flush
              />
            ) : undefined
          }
        />
      </div>
    );
  }
  return (
    <div className="px-1 py-0.5">
      <ProactiveCardView
        card={shownCard}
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
                      toastManager.add({ type: "error", title: gt("Could not open the link") });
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
          canOpen &&
          card.app &&
          (slackPreviewPath || card.kind === "calendar_glance" || card.kind === "mail_digest") ? (
            <InlineAppPreview
              title={entry.displayName}
              src={resolveWorkspaceAppPath(entry.url, slackPreviewPath ?? card.app.path)}
              onPopOut={openTarget}
              partition={partition}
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
                    title: gt("Could not send"),
                    description: cause instanceof Error ? cause.message : undefined,
                  }),
                );
              }
        }
      />
    </div>
  );
}
