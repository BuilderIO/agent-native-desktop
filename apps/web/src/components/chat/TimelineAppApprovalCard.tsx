import { useAtomValue } from "@effect/atom-react";
import { AppActionApprovalId, type ScopedThreadRef } from "@t3tools/contracts";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { decideWorkspaceAppApproval, type WorkspaceAppApprovalOutcome } from "@agent-native/shell";
import { ShieldCheckIcon, ShieldIcon } from "lucide-react";
import { memo, use, useState } from "react";

import { readLocalApi } from "../../localApi";
import { InlineButton } from "../ui/button";
import { WorkLogRow } from "./WorkLog";
import { TimelineRowCtx } from "./timelineRowContext";
import type { ToolApprovalRequest } from "./toolApprovalRequest";

const OUTCOME_TEXT: Record<WorkspaceAppApprovalOutcome, string> = {
  approved: "Approved",
  denied: "Denied",
  expired: "This request expired. Ask the agent to try again.",
  already_decided: "This request was already decided or used.",
  unavailable: "Could not reach the app. Open it in the app pane, signed in, and try again.",
};

/**
 * An app waiting on the person: either to be connected, or to let one held action run. The agent
 * tools answer `needs_approval` and the agent is told to surface it, but as plain tool text that
 * request is easy to miss - it has been reported as "the connector returned a temporary error". This
 * card puts the decision in the thread, next to the tool row.
 */
export const TimelineAppApprovalCard = memo(function TimelineAppApprovalCard({
  request,
  onSendAppMessage,
  threadRef,
}: {
  request: ToolApprovalRequest;
  /** Where a decision is reported to the agent when the card sits outside the timeline. */
  onSendAppMessage?: (text: string, target?: ScopedThreadRef) => Promise<void>;
  threadRef?: ScopedThreadRef | undefined;
}) {
  const app = request.appName?.trim() || "the app";
  // The card also renders outside a timeline (settings previews, tests), where no thread can be messaged.
  const timeline = use(TimelineRowCtx);
  const sendAppMessage = onSendAppMessage ?? timeline?.onSendAppMessage;
  const target = threadRef ?? timeline?.threadRef ?? undefined;
  const [error, setError] = useState<string | null>(null);
  const [outcome, setOutcome] = useState<WorkspaceAppApprovalOutcome | "sending" | null>(null);
  const open = () => {
    void readLocalApi()
      ?.shell.openExternal(request.url)
      .catch(() => {
        // A refused or failed open leaves the URL visible below, so the person can still reach it.
      });
  };
  const reportDecision = (
    result: WorkspaceAppApprovalOutcome,
    decision: "approve" | "deny",
    send: typeof sendAppMessage,
    destination: typeof target,
  ) => {
    setOutcome(result);
    if (result === "approved" && decision === "approve")
      void send?.(
        `Approved ${request.actionName} in ${app}. Run it again now with the same arguments.`,
        destination,
      ).catch(() => setError("Could not tell the agent. Send it a message to continue."));
    if (result === "denied" && decision === "deny")
      void send?.(`Denied ${request.actionName} in ${app}. Do not run it.`, destination).catch(() =>
        setError("Could not tell the agent about the denial."),
      );
  };
  const decide = (decision: "approve" | "deny") => {
    const destination = target;
    const send = sendAppMessage;
    setOutcome("sending");
    setError(null);
    void decideWorkspaceAppApproval(request.url, decision).then((result) =>
      reportDecision(result, decision, send, destination),
    );
  };
  if (request.actionName !== null) {
    const decided = outcome !== null && outcome !== "sending" && outcome !== "unavailable";
    return (
      <WorkLogRow
        role="group"
        aria-label={`Approval needed for ${app}`}
        data-app-approval="action"
        wrapLabel
        icon={<ShieldIcon aria-hidden className="block size-4 shrink-0 stroke-2 text-icon-muted" />}
        label={
          <span className="text-sm leading-relaxed text-foreground">
            {app} wants to run <code className="text-xs">{request.actionName}</code>
          </span>
        }
      >
        <div className="ms-7.5 flex min-w-0 flex-col gap-1 pb-1 text-xs">
          {request.desktopAction !== undefined ? (
            <pre className="whitespace-pre-wrap break-all select-text">
              {JSON.stringify(request.desktopAction.arguments)}
            </pre>
          ) : null}
          {error !== null ? (
            <span role="alert" className="text-warning">
              {error}
            </span>
          ) : null}
          {request.desktopAction !== undefined && target !== undefined ? (
            <DesktopActionDecision
              request={request}
              target={target}
              onDecided={(result, decision) =>
                reportDecision(result, decision, sendAppMessage, target)
              }
            />
          ) : request.desktopAction !== undefined ? (
            <span>Open this request in its thread to decide.</span>
          ) : decided ? (
            <span className="inline-flex items-center gap-1 text-muted-foreground">
              <ShieldCheckIcon aria-hidden className="size-3 shrink-0" />
              {OUTCOME_TEXT[outcome]}
            </span>
          ) : (
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
              <InlineButton
                onClick={() => decide("approve")}
                disabled={outcome === "sending"}
                aria-label={`Approve ${request.actionName} in ${app}`}
              >
                Approve
              </InlineButton>
              <InlineButton
                onClick={() => decide("deny")}
                disabled={outcome === "sending"}
                aria-label={`Deny ${request.actionName} in ${app}`}
              >
                Deny
              </InlineButton>
              {outcome === "unavailable" ? (
                <span className="text-warning">{OUTCOME_TEXT.unavailable}</span>
              ) : null}
            </div>
          )}
        </div>
      </WorkLogRow>
    );
  }
  return (
    <WorkLogRow
      role="group"
      aria-label={`Approval needed for ${app}`}
      data-app-approval="needs_approval"
      wrapLabel
      // Decorative only: a plain icon keeps this card independent of the row's timeline context.
      icon={<ShieldIcon aria-hidden className="block size-4 shrink-0 stroke-2 text-icon-muted" />}
      label={
        <span className="text-sm leading-relaxed text-foreground">
          Sign in to {app} to let the agent use it
        </span>
      }
    >
      <div className="ms-7.5 flex min-w-0 flex-col gap-1 pb-1 text-xs">
        <span className="inline-flex items-center gap-1 text-warning">
          <ShieldIcon aria-hidden className="size-3 shrink-0" />
          Approval needed - this is not a temporary error
        </span>
        {request.message ? (
          <span className="text-muted-foreground select-text wrap-anywhere">{request.message}</span>
        ) : null}
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <InlineButton onClick={open} aria-label={`Open the ${app} approval link`}>
            Open approval link
          </InlineButton>
          <code
            className="min-w-0 break-all text-2xs text-muted-foreground select-text"
            data-approval-url={request.url}
          >
            {request.url}
          </code>
        </div>
      </div>
    </WorkLogRow>
  );
});

function DesktopActionDecision({
  request,
  target,
  onDecided,
}: {
  request: ToolApprovalRequest;
  target: ScopedThreadRef;
  onDecided: (result: WorkspaceAppApprovalOutcome, decision: "approve" | "deny") => void;
}) {
  const decide = useAtomCommand(serverEnvironment.decideAppActionApproval, {
    reportFailure: false,
    reportDefect: false,
  });
  const allowed = useAtomValue(
    serverEnvironment.decideAppActionApproval.permissionAtom(target.environmentId),
  );
  const [state, setState] = useState<"sending" | "done" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const submit = async (decision: "approve" | "deny") => {
    const destination = target;
    const notify = onDecided;
    const action = request.desktopAction;
    if (action === undefined || state !== null) return;
    setState("sending");
    setError(null);
    const result = await decide({
      environmentId: destination.environmentId,
      input: {
        threadId: destination.threadId,
        id: AppActionApprovalId.make(action.id),
        app: action.app,
        tool: action.tool,
        arguments: action.arguments,
        decision,
      },
    });
    if (result._tag === "Failure") {
      const failure = squashAtomCommandFailure(result);
      setError(
        failure instanceof Error
          ? failure.message
          : "Could not decide this request. It may have expired or already been used.",
      );
      setState(null);
      return;
    }
    setState("done");
    notify(decision === "approve" ? "approved" : "denied", decision);
  };
  return (
    <div className="flex flex-wrap items-center gap-2">
      {state === "done" ? (
        <span>Decision sent</span>
      ) : (
        <>
          <InlineButton
            disabled={!allowed || state === "sending"}
            onClick={() => void submit("approve")}
            aria-label={`Approve ${request.actionName} in ${request.appName}`}
          >
            Approve
          </InlineButton>
          <InlineButton
            disabled={!allowed || state === "sending"}
            onClick={() => void submit("deny")}
            aria-label={`Deny ${request.actionName} in ${request.appName}`}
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
