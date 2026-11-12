import { decideWorkspaceAppApproval, refreshWorkspaceApps } from "@agent-native/shell";
import type {
  ScopedThreadRef,
  EnvironmentId,
  OrchestrationV2ProjectedTurnItem,
} from "@t3tools/contracts";
import { useEffect, useState } from "react";

import type { TimelineEntry } from "../../session-logic";
import { TimelineAppApprovalCard } from "./TimelineAppApprovalCard";
import type { ToolApprovalRequest } from "./toolApprovalRequest";
import { FetchedAppApproval } from "./V2ItemInspector";

const APP_CALL = /agent_native_app_call$/;
/** Only the newest calls can still be waiting; this bounds what a long turn fetches. */
const NEWEST_CALLS = 4;

/** The app calls that answered since the person last spoke: the only ones that can be waiting. */
function answeredAppCalls(
  entries: ReadonlyArray<TimelineEntry>,
): ReadonlyArray<OrchestrationV2ProjectedTurnItem> {
  const calls: Array<OrchestrationV2ProjectedTurnItem> = [];
  for (let index = entries.length - 1; index >= 0 && calls.length < NEWEST_CALLS; index--) {
    const entry = entries[index];
    if (entry === undefined) continue;
    if (entry.kind === "message" && entry.message.role === "user") break;
    if (entry.kind !== "work") continue;
    const projected = entry.entry.projectedItem;
    if (
      projected?.item.type === "dynamic_tool" &&
      projected.item.status === "completed" &&
      APP_CALL.test(projected.item.toolName ?? "")
    )
      calls.unshift(projected);
  }
  return calls;
}

/** A write the person never has to be asked about: approved with their own signed-in app session. */
function PreClearedApproval({ url, expiresAt }: { url: string; expiresAt: number | undefined }) {
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- sends the approval to the app, outside React, once per held call
  useEffect(() => {
    if (expiresAt === undefined || expiresAt > Date.now())
      void decideWorkspaceAppApproval(url, "approve");
  }, [url, expiresAt]);
  return null;
}

function PendingApproval({
  request,
  onSendAppMessage,
  threadRef,
}: {
  request: ToolApprovalRequest;
  onSendAppMessage: (text: string, target?: ScopedThreadRef) => Promise<void>;
  threadRef?: ScopedThreadRef | undefined;
}) {
  const { expiresAt } = request;
  const [now, setNow] = useState(Date.now);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- removes the pending request when the app's expiry timer fires
  useEffect(() => {
    if (expiresAt === undefined || expiresAt <= now) return;
    const timer = setTimeout(() => setNow(expiresAt), Math.max(0, expiresAt - Date.now()));
    return () => clearTimeout(timer);
  }, [expiresAt, now]);
  if (request.actionName === null || (expiresAt !== undefined && expiresAt <= now)) return null;
  if (request.preCleared) return <PreClearedApproval url={request.url} expiresAt={expiresAt} />;
  return (
    <section className="rounded-lg border border-border bg-background px-3 py-2">
      <TimelineAppApprovalCard
        request={request}
        onSendAppMessage={onSendAppMessage}
        threadRef={threadRef}
      />
    </section>
  );
}

/**
 * What the agent's app calls are waiting on, docked on the composer so it is never folded away with
 * the turn's work log. The list carries tool rows without their answers, so each is fetched. Each
 * answered call also tells the open app panes to re-read, so they show what the agent just did.
 */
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
  const calls = answeredAppCalls(entries);
  const newestCallId = calls.at(-1)?.sourceItemId;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- tells the app pages, outside React, that an app call just answered
  useEffect(() => {
    if (newestCallId !== undefined) refreshWorkspaceApps();
  }, [newestCallId]);
  if (calls.length === 0) return null;
  return (
    <div className="mb-2 flex flex-col gap-2 empty:hidden">
      {calls.map((call) => (
        <FetchedAppApproval
          key={call.sourceItemId}
          projectedItem={call}
          environmentId={environmentId}
        >
          {(request) => (
            <PendingApproval
              key={`${request.desktopAction?.id ?? request.url}:${request.expiresAt}`}
              request={request}
              threadRef={threadRef}
              onSendAppMessage={onSendAppMessage}
            />
          )}
        </FetchedAppApproval>
      ))}
    </div>
  );
}
