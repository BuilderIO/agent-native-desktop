import { RegistryContext, useAtomValue } from "@effect/atom-react";
import {
  appActionApprovalMessage,
  describeAppActionApproval,
} from "@t3tools/client-runtime/app-action-approval";
import type { PendingAppActionApproval, ScopedThreadRef } from "@t3tools/contracts";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import {
  decideWorkspaceAppApproval,
  useWorkspaceAppEntries,
  type WorkspaceAppApprovalOutcome,
  type ShellAppEntry,
} from "@agent-native/shell";
import { ShieldIcon } from "lucide-react";
import { memo, use, useEffectEvent, useEffect, useState } from "react";

import { resolveOriginAppLabel } from "../../lib/originAppLabel";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { InlineButton } from "../ui/button";
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "../ui/collapsible";
import { WorkLogRow } from "./WorkLog";
import { appReviewClearer, clearPreClearedAppReview } from "./appReviewClearer";
import { TimelineRowCtx } from "./timelineRowContext";
import { useWorkspaceAppLauncher } from "./workspaceAppLauncher";

const OUTCOME_TEXT: Record<WorkspaceAppApprovalOutcome, string> = {
  approved: "Approved",
  denied: "Denied",
  expired: "This request expired. Ask the agent to try again.",
  already_decided: "This request was already decided or used.",
  unavailable:
    "The app needs to be open and signed in. Open it beside the chat, then press Approve or Deny again once it has loaded.",
};

export const TimelineAppApprovalCard = memo(function TimelineAppApprovalCard({
  request,
  onSendAppMessage,
  threadRef,
  onRefresh,
  now,
  appUnavailable = false,
}: {
  request: PendingAppActionApproval;
  onSendAppMessage?: ((text: string, target?: ScopedThreadRef) => Promise<void>) | undefined;
  threadRef?: ScopedThreadRef | undefined;
  onRefresh: () => void;
  now?: number | undefined;
  appUnavailable?: boolean;
}) {
  const entries = useWorkspaceAppEntries();
  const app = resolveOriginAppLabel(entries, request.app);
  const timeline = use(TimelineRowCtx);
  const send = onSendAppMessage ?? timeline?.onSendAppMessage;
  const target = threadRef ?? timeline?.threadRef ?? undefined;
  const [openedAt] = useState(Date.now);
  if (request.kind === "app_review" && request.preCleared) return null;
  const description = describeAppActionApproval(request);
  const minutes = Math.max(0, Math.ceil((request.expiresAt - (now ?? openedAt)) / 60_000));
  const decision =
    target === undefined ? (
      <span>Open this request in its thread to decide.</span>
    ) : (
      <ActionDecision
        request={request}
        target={target}
        onRefresh={onRefresh}
        send={send}
        appUnavailable={appUnavailable}
        app={app}
      />
    );
  return (
    <WorkLogRow
      role="group"
      aria-label={description.headline}
      data-app-approval={request.kind}
      wrapLabel
      icon={<ShieldIcon aria-hidden className="block size-4 shrink-0 stroke-2 text-icon-muted" />}
      label={
        <span className="text-sm leading-relaxed text-foreground">{description.headline}</span>
      }
    >
      <div className="ms-7.5 flex min-w-0 flex-col gap-1 pb-1 text-xs">
        <span className="text-muted-foreground wrap-anywhere">
          {app?.displayName ?? description.appName}
        </span>
        {description.details.length > 0 ? (
          <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1 select-text">
            {description.details.map((row) => (
              <div key={row.label} className="contents">
                <dt className="text-muted-foreground">{row.label}</dt>
                <dd className="whitespace-pre-wrap wrap-anywhere">{row.value}</dd>
              </div>
            ))}
          </dl>
        ) : null}
        <span className="text-muted-foreground">
          {minutes > 0 ? `Expires in ${minutes} min` : "Expired"}
        </span>
        {decision}
        <Collapsible>
          <CollapsibleTrigger render={<InlineButton tone="muted" />}>Details</CollapsibleTrigger>
          <CollapsiblePanel animate={false}>
            <div className="flex max-h-64 flex-col gap-1 overflow-auto py-1 select-text">
              <span className="text-muted-foreground">Tool</span>
              <code className="whitespace-pre-wrap wrap-anywhere">
                {description.technical.tool}
              </code>
              <span className="text-muted-foreground">Arguments</span>
              <pre className="whitespace-pre-wrap wrap-anywhere">
                {description.technical.arguments}
              </pre>
            </div>
          </CollapsiblePanel>
        </Collapsible>
      </div>
    </WorkLogRow>
  );
});

function ActionDecision({
  request,
  target,
  onRefresh,
  send,
  appUnavailable,
  app,
}: {
  request: PendingAppActionApproval;
  target: ScopedThreadRef;
  onRefresh: () => void;
  send: ((text: string, target?: ScopedThreadRef) => Promise<void>) | undefined;
  appUnavailable: boolean;
  app: ShellAppEntry | null;
}) {
  const launcher = useWorkspaceAppLauncher();
  const decide = useAtomCommand(serverEnvironment.decideAppActionApproval, {
    reportFailure: false,
    reportDefect: false,
  });
  const allowed = useAtomValue(
    serverEnvironment.decideAppActionApproval.permissionAtom(target.environmentId),
  );
  const [state, setState] = useState<WorkspaceAppApprovalOutcome | "sending" | null>(
    appUnavailable ? "unavailable" : null,
  );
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
      void send?.(appActionApprovalMessage(decision, request.tool, request.app), target).catch(() =>
        setError("Could not tell the agent. Send it a message to continue."),
      );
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
      {state === "unavailable" ? (
        <>
          <span role="alert" className="text-warning">
            {OUTCOME_TEXT.unavailable}
          </span>
          <InlineButton
            disabled={!app || !launcher}
            onClick={() => {
              if (!app || !launcher) return;
              launcher.openApp(app);
              setState(null);
            }}
          >
            Open {app?.displayName ?? describeAppActionApproval(request).appName}
          </InlineButton>
        </>
      ) : state !== null && state !== "sending" ? (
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
  now,
}: {
  request: Extract<PendingAppActionApproval, { kind: "app_review" }>;
  target: ScopedThreadRef;
  onRefresh: () => void;
  listRevision: object | null;
  onSendAppMessage?: ((text: string, target?: ScopedThreadRef) => Promise<void>) | undefined;
  now?: number | undefined;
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
          now={now}
          appUnavailable={error === OUTCOME_TEXT.unavailable}
        />
      ) : null}
      {error !== null && error !== OUTCOME_TEXT.unavailable ? (
        <span role="alert">{error}</span>
      ) : null}
    </>
  );
}
