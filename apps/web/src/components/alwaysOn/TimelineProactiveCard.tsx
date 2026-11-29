import { isSafeAlwaysOnAppPath } from "@t3tools/shared/alwaysOnPolicy";
import type { ProactiveCard } from "@t3tools/contracts";
import { useWorkspaceAppEntries } from "@agent-native/shell";
import { useGT } from "gt-react";
import { use } from "react";

import { resolveOriginAppLabel } from "../../lib/originAppLabel";
import { usePrimarySettings } from "../../hooks/useSettings";
import { toastManager } from "../ui/toast";
import { TimelineRowCtx } from "../chat/timelineRowContext";
import { useWorkspaceAppLauncher } from "../chat/workspaceAppLauncher";
import { ProactiveCardView } from "./ProactiveCardView";

/** A card a bot shared, in the chat that shared it. Actions and the app open from here. */
export function TimelineProactiveCard({ card }: { readonly card: ProactiveCard }) {
  const gt = useGT();
  const timeline = use(TimelineRowCtx);
  const entries = useWorkspaceAppEntries();
  const launcher = useWorkspaceAppLauncher();
  const appCardsEnabled = usePrimarySettings((settings) => settings.alwaysOnAppCardsEnabled);
  const entry = card.app === undefined ? null : resolveOriginAppLabel(entries, card.app.appId);
  const canOpen =
    appCardsEnabled &&
    entry !== null &&
    launcher !== null &&
    card.app !== undefined &&
    isSafeAlwaysOnAppPath(card.app.path);
  const send = timeline.onSendAppMessage;
  return (
    <div className="px-1 py-0.5">
      <ProactiveCardView
        card={card}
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
