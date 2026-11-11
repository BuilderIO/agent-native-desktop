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
}: {
  request: ToolApprovalRequest;
  /** Where a decision is reported to the agent when the card sits outside the timeline. */
  onSendAppMessage?: (text: string) => Promise<void>;
}) {
  const app = request.appName?.trim() || "the app";
  // The card also renders outside a timeline (settings previews, tests), where no thread can be messaged.
  const timelineSend = use(TimelineRowCtx)?.onSendAppMessage;
  const sendAppMessage = onSendAppMessage ?? timelineSend;
  const [outcome, setOutcome] = useState<WorkspaceAppApprovalOutcome | "sending" | null>(null);
  const open = () => {
    void readLocalApi()
      ?.shell.openExternal(request.url)
      .catch(() => {
        // A refused or failed open leaves the URL visible below, so the person can still reach it.
      });
  };
  const decide = (decision: "approve" | "deny") => {
    setOutcome("sending");
    void decideWorkspaceAppApproval(request.url, decision).then((result) => {
      setOutcome(result);
      // The app runs nothing on approval; the agent has to make the same call again.
      if (result === "approved")
        void sendAppMessage?.(
          `Approved ${request.actionName} in ${app}. Run it again now with the same arguments.`,
        );
      if (result === "denied")
        void sendAppMessage?.(`Denied ${request.actionName} in ${app}. Do not run it.`);
    });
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
          {decided ? (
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
