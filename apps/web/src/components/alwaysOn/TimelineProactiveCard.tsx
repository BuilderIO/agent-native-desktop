import {
  alwaysOnConnectionDestination,
  isSafeAlwaysOnAppPath,
} from "@t3tools/shared/alwaysOnPolicy";
import { resolveWorkspaceAppPath, type AppCardSpec, type ProactiveCard } from "@t3tools/contracts";
import { showWorkspaceAppBesideChat, useWorkspaceAppEntries } from "@agent-native/shell";
import { useGT, useMessages } from "gt-react";
import { use } from "react";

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
  const canOpen =
    appCardsEnabled &&
    !(hasInlineApp && mcpAppFullscreenSupported) &&
    entry !== null &&
    launcher !== null &&
    card.app !== undefined &&
    isSafeAlwaysOnAppPath(card.app.path);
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
    return (
      <div className="px-1 py-0.5">
        <AppCardView
          card={appCard}
          editable
          onPrimaryAction={onAppCardAction}
          onDraftChange={onAppCardDraftChange}
        />
      </div>
    );
  }
  return (
    <div className="px-1 py-0.5">
      <ProactiveCardView
        card={shownCard}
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
        onOpenApp={canOpen ? () => launcher.openApp(entry, card.app?.path) : undefined}
        onAction={
          send === undefined
            ? undefined
            : (action) => {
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
