import { refreshWorkspaceApps } from "@agent-native/shell";
import type { ScopedThreadRef, EnvironmentId } from "@t3tools/contracts";
import { useEffect, useEffectEvent, useRef, useState } from "react";

import type { TimelineEntry } from "../../session-logic";
import { serverEnvironment } from "../../state/server";
import { useEnvironmentQuery } from "../../state/query";
import { TimelineAppApprovalCard, PreClearedAppReview } from "./TimelineAppApprovalCard";
import { createApprovalRefreshCursor } from "./toolApprovalRequest";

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
  const lastRefreshKey = useRef(refreshKey);
  const [now, setNow] = useState(Date.now);
  const items = query.data?.filter((item) => item.expiresAt > now) ?? [];
  const nextExpiry = items.reduce((earliest, item) => Math.min(earliest, item.expiresAt), Infinity);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- app tool status changes invalidate the server's authoritative pending list
  useEffect(() => {
    if (refreshKey !== lastRefreshKey.current) {
      lastRefreshKey.current = refreshKey;
      if (refreshKey !== "[]") refresh();
    }
    if (docked && refreshKey !== "[]") refreshWorkspaceApps();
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
      {items.map((request) =>
        request.kind === "app_review" && request.preCleared ? (
          docked ? (
            <PreClearedAppReview
              key={request.id}
              request={request}
              target={threadRef}
              onRefresh={refresh}
            />
          ) : null
        ) : (
          <TimelineAppApprovalCard
            key={request.id}
            request={request}
            threadRef={threadRef}
            onRefresh={refresh}
            onSendAppMessage={onSendAppMessage}
          />
        ),
      )}
    </div>
  );
}

export function PendingAppApprovals({
  entries,
  environmentId,
  onSendAppMessage,
  threadRef,
  updatedAt,
}: {
  entries: ReadonlyArray<TimelineEntry>;
  environmentId: EnvironmentId;
  onSendAppMessage: (text: string, target?: ScopedThreadRef) => Promise<void>;
  threadRef?: ScopedThreadRef | undefined;
  updatedAt?: string | undefined;
}) {
  if (threadRef === undefined) return null;
  return (
    <ThreadPendingAppApprovals
      key={`${environmentId}:${threadRef.threadId}`}
      entries={entries}
      threadRef={{ environmentId, threadId: threadRef.threadId }}
      updatedAt={updatedAt}
      onSendAppMessage={onSendAppMessage}
    />
  );
}

function ThreadPendingAppApprovals({
  entries,
  threadRef,
  updatedAt,
  onSendAppMessage,
}: {
  entries: ReadonlyArray<TimelineEntry>;
  threadRef: ScopedThreadRef;
  updatedAt: string | undefined;
  onSendAppMessage: (text: string, target?: ScopedThreadRef) => Promise<void>;
}) {
  const [openedAt] = useState(Date.now);
  const [scan] = useState(createApprovalRefreshCursor);
  const refreshKey = scan(`${threadRef.environmentId}:${threadRef.threadId}`, entries);
  const recent = updatedAt !== undefined && Date.parse(updatedAt) > openedAt - 15 * 60_000;
  const [activated, setActivated] = useState(false);
  const active = activated || recent || refreshKey !== "[]";
  if (active && !activated) setActivated(true);
  if (!active) return null;
  return (
    <ThreadAppApprovals
      threadRef={threadRef}
      refreshKey={refreshKey}
      onSendAppMessage={onSendAppMessage}
      docked
    />
  );
}
