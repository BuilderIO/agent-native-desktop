import { RegistryContext, useAtomValue } from "@effect/atom-react";
import type { PendingAppActionApproval, ScopedThreadRef } from "@t3tools/contracts";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import { decideWorkspaceAppApproval, type WorkspaceAppApprovalOutcome } from "@agent-native/shell";
import { ShieldIcon } from "lucide-react";
import { memo, use, useEffectEvent, useEffect, useState } from "react";

import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { InlineButton } from "../ui/button";
import { WorkLogRow } from "./WorkLog";
import { appReviewClearer, clearPreClearedAppReview } from "./appReviewClearer";
import { TimelineRowCtx } from "./timelineRowContext";

const OUTCOME_TEXT: Record<WorkspaceAppApprovalOutcome, string> = {
  approved: "Approved",
  denied: "Denied",
  expired: "This request expired. Ask the agent to try again.",
  already_decided: "This request was already decided or used.",
  unavailable: "Could not reach the app. Open it in the app pane, signed in, and try again.",
};

export const TimelineAppApprovalCard = memo(function TimelineAppApprovalCard({
  request,
  onSendAppMessage,
  threadRef,
  onRefresh,
}: {
  request: PendingAppActionApproval;
  onSendAppMessage?: ((text: string, target?: ScopedThreadRef) => Promise<void>) | undefined;
  threadRef?: ScopedThreadRef | undefined;
  onRefresh: () => void;
}) {
  const timeline = use(TimelineRowCtx);
  const send = onSendAppMessage ?? timeline?.onSendAppMessage;
  const target = threadRef ?? timeline?.threadRef ?? undefined;
  if (request.kind === "app_review" && request.preCleared) return null;
  const decision =
    target === undefined ? (
      <span>Open this request in its thread to decide.</span>
    ) : (
      <ActionDecision request={request} target={target} onRefresh={onRefresh} send={send} />
    );
  return (
    <WorkLogRow
      role="group"
      aria-label={`Approval needed for ${request.app}`}
      data-app-approval={request.kind}
      wrapLabel
      icon={<ShieldIcon aria-hidden className="block size-4 shrink-0 stroke-2 text-icon-muted" />}
      label={
        <span className="text-sm leading-relaxed text-foreground">
          {request.app} wants to run <code className="text-xs">{request.tool}</code>
        </span>
      }
    >
      <div className="ms-7.5 flex min-w-0 flex-col gap-1 pb-1 text-xs">
        <pre className="whitespace-pre-wrap break-all select-text">
          {JSON.stringify(request.arguments)}
        </pre>
        {decision}
      </div>
    </WorkLogRow>
  );
});

function ActionDecision({
  request,
  target,
  onRefresh,
  send,
}: {
  request: PendingAppActionApproval;
  target: ScopedThreadRef;
  onRefresh: () => void;
  send: ((text: string, target?: ScopedThreadRef) => Promise<void>) | undefined;
}) {
  const decide = useAtomCommand(serverEnvironment.decideAppActionApproval, {
    reportFailure: false,
    reportDefect: false,
  });
  const allowed = useAtomValue(
    serverEnvironment.decideAppActionApproval.permissionAtom(target.environmentId),
  );
  const [state, setState] = useState<WorkspaceAppApprovalOutcome | "sending" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const complete = async (outcome: WorkspaceAppApprovalOutcome, decision: "approve" | "deny") => {
    if (outcome === "unavailable") {
      setState(outcome);
      onRefresh();
      return;
    }
    const result = await decide({
      environmentId: target.environmentId,
      input: {
        threadId: target.threadId,
        id: request.id,
        app: request.app,
        tool: request.tool,
        arguments: request.arguments,
        decision,
        ...(request.kind === "app_review" ? { reviewOutcome: outcome } : {}),
      },
    });
    if (result._tag === "Failure") {
      const failure = squashAtomCommandFailure(result);
      setError(failure instanceof Error ? failure.message : "Could not decide this request.");
      setState(null);
      onRefresh();
      return;
    }
    setState(outcome);
    onRefresh();
    if (
      (outcome === "approved" && decision === "approve") ||
      (outcome === "denied" && decision === "deny")
    )
      void send?.(
        outcome === "approved"
          ? `Approved ${request.tool} in ${request.app}. Run it again now with the same arguments.`
          : `Denied ${request.tool} in ${request.app}. Do not run it.`,
        target,
      ).catch(() => setError("Could not tell the agent. Send it a message to continue."));
  };
  const submit = async (decision: "approve" | "deny") => {
    if (!allowed || state === "sending" || request.expiresAt <= Date.now()) {
      onRefresh();
      return;
    }
    setState("sending");
    setError(null);
    const report = complete;
    const outcome =
      request.kind === "app_review"
        ? await decideWorkspaceAppApproval(request.url, decision)
        : decision === "approve"
          ? "approved"
          : "denied";
    await report(outcome, decision);
  };
  return (
    <div className="flex flex-wrap items-center gap-2">
      {state !== null && state !== "sending" && state !== "unavailable" ? (
        <span>{OUTCOME_TEXT[state]}</span>
      ) : (
        <>
          <InlineButton
            disabled={!allowed || state === "sending"}
            onClick={() => void submit("approve")}
            aria-label={`Approve ${request.tool} in ${request.app}`}
          >
            Approve
          </InlineButton>
          <InlineButton
            disabled={!allowed || state === "sending"}
            onClick={() => void submit("deny")}
            aria-label={`Deny ${request.tool} in ${request.app}`}
          >
            Deny
          </InlineButton>
          {state === "unavailable" ? (
            <span className="text-warning">{OUTCOME_TEXT.unavailable}</span>
          ) : null}
        </>
      )}
      {error !== null ? (
        <span role="alert" className="text-warning">
          {error}
        </span>
      ) : null}
    </div>
  );
}

export function PreClearedAppReview({
  request,
  target,
  onRefresh,
  listRevision,
  onSendAppMessage,
}: {
  request: Extract<PendingAppActionApproval, { kind: "app_review" }>;
  target: ScopedThreadRef;
  onRefresh: () => void;
  listRevision: object | null;
  onSendAppMessage?: ((text: string, target?: ScopedThreadRef) => Promise<void>) | undefined;
}) {
  const registry = use(RegistryContext);
  const decide = useAtomCommand(serverEnvironment.decideAppActionApproval, {
    reportFailure: false,
    reportDefect: false,
  });
  const allowed = useAtomValue(
    serverEnvironment.decideAppActionApproval.permissionAtom(target.environmentId),
  );
  const clearer = appReviewClearer(registry);
  const key = JSON.stringify([target.environmentId, target.threadId, request.id]);
  const [error, setError] = useState<string | null>(() => {
    if (!clearer.needsDecision(key)) return null;
    const failure = clearer.failure(key);
    return failure instanceof Error ? failure.message : OUTCOME_TEXT.unavailable;
  });
  const clear = useEffectEvent(
    (clearKey: string, id: PendingAppActionApproval["id"], revision: object) => {
      void clearPreClearedAppReview(
        clearer,
        clearKey,
        request.expiresAt,
        () => decideWorkspaceAppApproval(request.url, "approve"),
        (reviewOutcome) =>
          decide({
            environmentId: target.environmentId,
            input: {
              threadId: target.threadId,
              id,
              app: request.app,
              tool: request.tool,
              arguments: request.arguments,
              decision: "approve",
              reviewOutcome,
            },
          }),
        onRefresh,
        revision,
      )?.then(
        (outcome) => {
          setError(outcome === "unavailable" ? OUTCOME_TEXT.unavailable : null);
        },
        (failure: unknown) => {
          setError(failure instanceof Error ? failure.message : "Could not decide this request.");
        },
      );
    },
  );
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- clears pre-approved app holds through the signed-in webview
  useEffect(() => {
    if (allowed && listRevision !== null && request.expiresAt > Date.now())
      clear(key, request.id, listRevision);
  }, [allowed, key, request.id, request.expiresAt, listRevision]);
  return (
    <>
      {error !== null ? (
        <TimelineAppApprovalCard
          request={{ ...request, preCleared: false }}
          threadRef={target}
          onRefresh={onRefresh}
          onSendAppMessage={onSendAppMessage}
        />
      ) : null}
      {error !== null ? <span role="alert">{error}</span> : null}
    </>
  );
}
