import { refreshWorkspaceApps } from "@agent-native/shell";
import type { ScopedThreadRef, EnvironmentId } from "@t3tools/contracts";
import { useEffect, useEffectEvent, useState } from "react";

import type { TimelineEntry } from "../../session-logic";
import { serverEnvironment } from "../../state/server";
import { useEnvironmentQuery } from "../../state/query";
import { TimelineAppApprovalCard } from "./TimelineAppApprovalCard";
import { approvalRefreshKey } from "./toolApprovalRequest";

export function ThreadAppApprovals({
  threadRef,
  refreshKey,
  onSendAppMessage,
  docked = false,
}: {
  threadRef: ScopedThreadRef;
  refreshKey: string;
  onSendAppMessage?: ((text: string, target?: ScopedThreadRef) => Promise<void>) | undefined;
  docked?: boolean;
}) {
  const query = useEnvironmentQuery(
    serverEnvironment.appActionApprovals({
      environmentId: threadRef.environmentId,
      input: { threadId: threadRef.threadId },
    }),
  );
  const refresh = query.refresh;
  const [now, setNow] = useState(Date.now);
  const items = query.data?.filter((item) => item.expiresAt > now) ?? [];
  const nextExpiry = items.reduce((earliest, item) => Math.min(earliest, item.expiresAt), Infinity);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- app tool status changes invalidate the server's authoritative pending list
  useEffect(() => {
    if (refreshKey === "[]") return;
    refresh();
    if (docked) refreshWorkspaceApps();
  }, [refreshKey, refresh, docked]);
  const scheduleExpiry = useEffectEvent((expiresAt: number) => {
    const timer = setTimeout(
      () => {
        setNow(expiresAt);
        refresh();
      },
      Math.max(0, expiresAt - Date.now()),
    );
    return () => clearTimeout(timer);
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- expiry invalidates pending server records without polling
  useEffect(() => {
    if (Number.isFinite(nextExpiry)) return scheduleExpiry(nextExpiry);
  }, [nextExpiry]);
  return (
    <div className={docked ? "mb-2 flex flex-col gap-2 empty:hidden" : "contents"}>
      {items
        .filter((item) => docked || item.kind !== "app_review" || !item.preCleared)
        .map((request) => (
          <TimelineAppApprovalCard
            key={
              request.kind === "app_review" && request.preCleared
                ? `${request.id}:${refreshKey}`
                : request.id
            }
            request={request}
            threadRef={threadRef}
            onRefresh={refresh}
            onSendAppMessage={onSendAppMessage}
          />
        ))}
    </div>
  );
}

export function PendingAppApprovals({
  entries,
  environmentId,
  onSendAppMessage,
  threadRef,
}: {
  entries: ReadonlyArray<TimelineEntry>;
  environmentId: EnvironmentId;
  onSendAppMessage: (text: string, target?: ScopedThreadRef) => Promise<void>;
  threadRef?: ScopedThreadRef | undefined;
}) {
  const refreshKey = approvalRefreshKey(entries);
  const threadKey = threadRef === undefined ? null : `${environmentId}:${threadRef.threadId}`;
  const [activatedThread, setActivatedThread] = useState<string | null>(null);
  if (refreshKey !== "[]" && threadKey !== activatedThread) setActivatedThread(threadKey);
  if (threadRef === undefined || (refreshKey === "[]" && activatedThread !== threadKey))
    return null;
  return (
    <ThreadAppApprovals
      key={threadKey}
      threadRef={{ environmentId, threadId: threadRef.threadId }}
      refreshKey={refreshKey}
      onSendAppMessage={onSendAppMessage}
      docked
    />
  );
}
