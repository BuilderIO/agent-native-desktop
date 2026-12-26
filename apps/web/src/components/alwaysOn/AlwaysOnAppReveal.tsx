import {
  effectiveWorkspaceAppMode,
  selectedWorkspaceAppKey,
  shellAppKey,
  showWorkspaceAppBesideChat,
  workspaceAppEntries,
} from "@agent-native/shell";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { resolveWorkspaceAppPath } from "@t3tools/contracts/workspaceAppPath";
import { type ScopedThreadRef } from "@t3tools/contracts/environment";
import { isSafeAlwaysOnAppPath } from "@t3tools/shared/alwaysOnPolicy";
import { useEffect, useEffectEvent, useRef } from "react";

import { resolveOriginAppLabel } from "../../lib/originAppLabel";
import { useAlwaysOn } from "../../state/alwaysOn";

export function AlwaysOnAppReveal(props: {
  readonly visibleThread: ScopedThreadRef | null;
  readonly selectedAppKey: string | null;
}) {
  const { visibleThread, selectedAppKey } = props;
  const { state, environmentId, appCardsEnabled } = useAlwaysOn();
  const threadKey =
    visibleThread !== null && visibleThread.environmentId === environmentId
      ? scopedThreadKey(visibleThread)
      : null;
  const activeBot = state?.bots.find((bot) => bot.threadId === visibleThread?.threadId);
  const latest = state?.feed.find(
    (item) =>
      item.botId === activeBot?.id &&
      item.status === "delivered" &&
      item.autoHandled !== true &&
      item.card.app !== undefined,
  );
  const latestPath = latest?.card.app;
  const loaded = state !== null && activeBot !== undefined;
  const previous = useRef<{ threadKey: string; id: string | null; at: string | null } | null>(null);
  const opened = useRef<{ threadKey: string; appKey: string } | null>(null);
  const dismissed = useRef(new Set<string>());
  const currentThreadKey = useEffectEvent(() => threadKey);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reconciles live card delivery and manual closes with the desktop workspace pane
  useEffect(() => {
    if (opened.current?.threadKey === threadKey && selectedAppKey === null) {
      dismissed.current.add(opened.current.threadKey);
      opened.current = null;
    }
    if (!appCardsEnabled || !loaded || threadKey === null) {
      previous.current = null;
      return;
    }

    const before = previous.current;
    if (before?.threadKey !== threadKey) {
      previous.current = { threadKey, id: latest?.id ?? null, at: latest?.createdAt ?? null };
      return;
    }
    if (!latest || !latestPath || latest.id === before.id) return;
    if (before.at !== null && latest.createdAt <= before.at) return;
    previous.current = { threadKey, id: latest.id, at: latest.createdAt };

    const canShow = () =>
      Boolean(window.desktopBridge) &&
      document.visibilityState === "visible" &&
      document.hasFocus() &&
      document.activeElement?.tagName !== "WEBVIEW" &&
      currentThreadKey() === threadKey &&
      !dismissed.current.has(threadKey) &&
      (selectedWorkspaceAppKey() === null || effectiveWorkspaceAppMode() === "panel");
    const activeApp = selectedWorkspaceAppKey();
    const ownsPane = opened.current?.threadKey === threadKey && opened.current.appKey === activeApp;
    if (!canShow() || (activeApp !== null && !ownsPane) || !isSafeAlwaysOnAppPath(latestPath.path))
      return;
    const entry = resolveOriginAppLabel(workspaceAppEntries(), latestPath.appId);
    if (!entry) return;
    let url: string;
    try {
      url = resolveWorkspaceAppPath(entry.url, latestPath.path);
    } catch {
      return;
    }
    const appKey = shellAppKey(entry);
    void showWorkspaceAppBesideChat(entry, url, canShow).then(
      (shown) => {
        if (shown && selectedWorkspaceAppKey() === appKey) opened.current = { threadKey, appKey };
      },
      (error: unknown) => console.error("Could not show the agent's app view", error),
    );
  }, [appCardsEnabled, latest, latestPath, loaded, selectedAppKey, threadKey]);
  return null;
}
