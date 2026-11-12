import { refreshWorkspaceApps } from "@agent-native/shell";
import { useAtomRefresh, useAtomValue } from "@effect/atom-react";
import { AsyncResult } from "effect/reactivity";
import type { ScopedThreadRef, EnvironmentId } from "@t3tools/contracts";
import { useEffect, useEffectEvent, useRef, useState } from "react";

import type { TimelineEntry } from "../../session-logic";
import { serverEnvironment } from "../../state/server";
import { TimelineAppApprovalCard, PreClearedAppReview } from "./TimelineAppApprovalCard";
import { createApprovalRefreshKey } from "./toolApprovalRequest";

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
  const atom = serverEnvironment.appActionApprovals({
    environmentId: threadRef.environmentId,
    input: { threadId: threadRef.threadId },
  });
  const result = useAtomValue(atom);
  const refresh = useAtomRefresh(atom);
  const data = AsyncResult.getOrElse(result, () => []);
  const listRevision = result._tag === "Success" && !result.waiting ? result : null;
  const lastRefreshKey = useRef(refreshKey);
  const [now, setNow] = useState(Date.now);
  const items = data.filter((item) => item.expiresAt > now);
  const nextExpiry = items.reduce((earliest, item) => Math.min(earliest, item.expiresAt), Infinity);
  const nextTick = items.reduce((earliest, item) => {
    const minutes = Math.ceil((item.expiresAt - now) / 60_000);
    return Math.min(earliest, item.expiresAt - (minutes - 1) * 60_000);
  }, Infinity);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- app tool status changes invalidate the server's authoritative pending list
  useEffect(() => {
    if (refreshKey !== lastRefreshKey.current) {
      lastRefreshKey.current = refreshKey;
      if (refreshKey !== "[]") refresh();
    }
    if (docked && refreshKey !== "[]") refreshWorkspaceApps();
  }, [refreshKey, refresh, docked]);
  const scheduleExpiry = useEffectEvent((tickAt: number, expiresAt: number) => {
    const timer = setTimeout(
      () => {
        const current = Math.max(tickAt, Date.now());
        setNow(current);
        if (current >= expiresAt) refresh();
      },
      Math.max(0, tickAt - Date.now()),
    );
    return () => clearTimeout(timer);
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- one timer updates minute labels and invalidates expired server records
  useEffect(() => {
    if (Number.isFinite(nextTick)) return scheduleExpiry(nextTick, nextExpiry);
  }, [nextTick, nextExpiry]);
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
              listRevision={listRevision}
              onSendAppMessage={onSendAppMessage}
              now={now}
            />
          ) : null
        ) : (
          <TimelineAppApprovalCard
            key={request.id}
            request={request}
            threadRef={threadRef}
            onRefresh={refresh}
            onSendAppMessage={onSendAppMessage}
            now={now}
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
  const [keyForTail] = useState(createApprovalRefreshKey);
  const refreshKey = keyForTail(entries, updatedAt);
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
