import { isPreClearedAppReview, isWorkspaceAppApprovalUrl } from "@t3tools/contracts";
import { useAtomValue } from "@effect/atom-react";
import {
  appActionApprovalMessage,
  describeAppActionApproval,
} from "@t3tools/client-runtime/app-action-approval";
import type { PendingAppActionApproval, ScopedThreadRef } from "@t3tools/contracts";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import {
  decideWorkspaceAppApproval,
  useWorkspaceAppEntries,
  useWorkspaceAppApprovalAvailable,
  type WorkspaceAppApprovalOutcome,
  type ShellAppEntry,
} from "@agent-native/shell";
import { msg, T, useGT, useMessages, Var } from "gt-react";
import { ShieldIcon } from "lucide-react";
import { memo, use, useId, useState } from "react";

import { resolveOriginAppLabel } from "../../lib/originAppLabel";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { ApprovalActionButton } from "./ComposerPendingApprovalActions";
import { Alert, AlertDescription, AlertTitle } from "../ui/alert";
import { Button } from "../ui/button";
import { TimelineApprovalSecondary, TimelineApprovalTitle } from "./TimelineApproval";
import { TimelineRowCtx } from "./timelineRowContext";
import { useWorkspaceAppLauncher } from "./workspaceAppLauncher";

const OUTCOME_TEXT = {
  approved: msg("Approved"),
  denied: msg("Denied"),
  expired: msg("This request expired. Ask the agent to try again."),
  already_decided: msg("This request was already decided or used."),
  unavailable: msg(
    "The app needs to be open and signed in. Open it beside the chat, then press Approve or Deny again once it has loaded.",
  ),
} satisfies Record<WorkspaceAppApprovalOutcome, string>;

export const TimelineAppApprovalCard = memo(function TimelineAppApprovalCard({
  request,
  onSendAppMessage,
  threadRef,
  onRefresh,
  now,
}: {
  request: PendingAppActionApproval;
  onSendAppMessage?: ((text: string, target?: ScopedThreadRef) => Promise<void>) | undefined;
  threadRef?: ScopedThreadRef | undefined;
  onRefresh: () => void;
  now?: number | undefined;
}) {
  const entries = useWorkspaceAppEntries();
  const app = resolveOriginAppLabel(entries, request.app);
  const timeline = use(TimelineRowCtx);
  const send = onSendAppMessage ?? timeline?.onSendAppMessage;
  const target = threadRef ?? timeline?.threadRef ?? undefined;
  const [openedAt] = useState(Date.now);
  const [detailsOpen, setDetailsOpen] = useState(false);
  const detailsId = useId();
  if (isPreClearedAppReview(request)) return null;
  const description = describeAppActionApproval(request);
  const minutes = Math.max(0, Math.ceil((request.expiresAt - (now ?? openedAt)) / 60_000));
  const decision =
    target === undefined ? (
      <span>
        <T>Open this request in its thread to decide.</T>
      </span>
    ) : (
      <ActionDecision
        request={request}
        target={target}
        onRefresh={onRefresh}
        send={send}
        app={app}
      />
    );
  return (
    <Alert
      variant="default"
      controlAlignment="first-line"
      role="group"
      aria-label={description.headline}
      data-app-approval={request.kind}
    >
      <ShieldIcon aria-hidden />
      <AlertTitle>
        <TimelineApprovalTitle>{description.headline}</TimelineApprovalTitle>
      </AlertTitle>
      <AlertDescription>
        <TimelineApprovalSecondary>
          {app?.displayName ?? description.appName}
        </TimelineApprovalSecondary>
        {description.details.length > 0 ? (
          <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1 select-text">
            {description.details.map((row) => (
              <div key={row.label} className="contents">
                <dt className="text-muted-foreground">{row.label}</dt>
                <dd className="whitespace-pre-wrap">
                  <TimelineApprovalSecondary>{row.value}</TimelineApprovalSecondary>
                </dd>
              </div>
            ))}
          </dl>
        ) : null}
        <TimelineApprovalSecondary>
          {minutes > 0 ? (
            <T>
              Expires in <Var>{minutes}</Var> min
            </T>
          ) : (
            <T>Expired</T>
          )}
        </TimelineApprovalSecondary>
        <div className="flex items-center justify-between gap-2">
          {decision}
          <Button
            size="xs"
            variant="ghost"
            aria-expanded={detailsOpen}
            aria-controls={detailsId}
            onClick={() => setDetailsOpen(!detailsOpen)}
          >
            <T>Details</T>
          </Button>
        </div>
        {detailsOpen ? (
          <div
            id={detailsId}
            className="flex max-h-64 flex-col gap-1 overflow-auto py-1 select-text"
          >
            <span className="text-muted-foreground">
              <T>Tool</T>
            </span>
            <code className="whitespace-pre-wrap wrap-anywhere">{description.technical.tool}</code>
            <span className="text-muted-foreground">
              <T>Arguments</T>
            </span>
            <pre className="whitespace-pre-wrap wrap-anywhere">
              {description.technical.arguments}
            </pre>
          </div>
        ) : null}
      </AlertDescription>
    </Alert>
  );
});

function ActionDecision({
  request,
  target,
  onRefresh,
  send,
  app,
}: {
  request: PendingAppActionApproval;
  target: ScopedThreadRef;
  onRefresh: () => void;
  send: ((text: string, target?: ScopedThreadRef) => Promise<void>) | undefined;
  app: ShellAppEntry | null;
}) {
  const gt = useGT();
  const m = useMessages();
  const launcher = useWorkspaceAppLauncher();
  const decide = useAtomCommand(serverEnvironment.decideAppActionApproval, {
    reportFailure: false,
    reportDefect: false,
  });
  const allowed = useAtomValue(
    serverEnvironment.decideAppActionApproval.permissionAtom(target.environmentId),
  );
  const [state, setState] = useState<WorkspaceAppApprovalOutcome | "sending" | "ready" | null>(
    null,
  );
  const appAvailable = useWorkspaceAppApprovalAvailable(
    request.kind === "app_review" ? request.url : undefined,
    target.environmentId,
  );
  const refused =
    request.kind === "app_review" && (!app || !isWorkspaceAppApprovalUrl(app.url, request.url));
  const unavailable = state === "unavailable" || !appAvailable;
  const [error, setError] = useState<string | null>(null);
  const complete = async (outcome: WorkspaceAppApprovalOutcome, decision: "approve" | "deny") => {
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
      setError(failure instanceof Error ? failure.message : gt("Could not decide this request."));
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
        setError(gt("Could not tell the agent. Send it a message to continue.")),
      );
  };
  const submit = async (decision: "approve" | "deny") => {
    if (refused || !allowed || state === "sending" || request.expiresAt <= Date.now()) {
      onRefresh();
      return;
    }
    setState("sending");
    setError(null);
    const report = complete;
    try {
      const outcome =
        request.kind === "app_review"
          ? await decideWorkspaceAppApproval(
              request.url,
              decision,
              target.environmentId,
              request.app,
            )
          : decision === "approve"
            ? "approved"
            : "denied";
      await report(outcome, decision);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : gt("Could not decide this request."));
      setState(null);
    }
  };
  return (
    <div className="flex flex-wrap items-center gap-2">
      {refused ? (
        <span role="alert" className="text-destructive">
          <T>
            Refused to open this review: its URL does not match the configured app approval
            endpoint.
          </T>
        </span>
      ) : unavailable ? (
        <>
          <span role="alert" className="text-warning">
            {m(OUTCOME_TEXT.unavailable)}
          </span>
          <ApprovalActionButton
            disabled={!app || !launcher}
            onClick={() => {
              if (!app || !launcher) return;
              launcher.openApp(app);
              setState("ready");
            }}
          >
            <T>
              Open <Var>{app?.displayName ?? describeAppActionApproval(request).appName}</Var>
            </T>
          </ApprovalActionButton>
        </>
      ) : state !== null && state !== "sending" && state !== "ready" ? (
        <span>{m(OUTCOME_TEXT[state])}</span>
      ) : (
        <>
          <ApprovalActionButton
            disabled={!allowed || state === "sending"}
            onClick={() => void submit("deny")}
            aria-label={gt("Deny {tool} in {app}", { tool: request.tool, app: request.app })}
          >
            <T>Deny</T>
          </ApprovalActionButton>
          <ApprovalActionButton
            primary
            disabled={!allowed || state === "sending"}
            onClick={() => void submit("approve")}
            aria-label={gt("Approve {tool} in {app}", { tool: request.tool, app: request.app })}
          >
            <T>Approve</T>
          </ApprovalActionButton>
        </>
      )}
      {error !== null ? (
        <span role="alert" className="text-destructive">
          {error}
        </span>
      ) : null}
    </div>
  );
}
