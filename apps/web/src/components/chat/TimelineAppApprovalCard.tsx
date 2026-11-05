import { ShieldIcon } from "lucide-react";
import { memo } from "react";

import { readLocalApi } from "../../localApi";
import { InlineButton } from "../ui/button";
import { WorkLogRow } from "./WorkLog";
import type { ToolApprovalRequest } from "./toolApprovalRequest";

/**
 * An app connection waiting on the person. The agent tools answer `needs_approval` with a link and
 * the agent is told to surface it, but as plain tool text that request is easy to miss - it has been
 * reported as "the connector returned a temporary error". This card puts the link in the thread,
 * next to the tool row, in the same language as the pending-approval row for permission requests.
 */
export const TimelineAppApprovalCard = memo(function TimelineAppApprovalCard({
  request,
}: {
  request: ToolApprovalRequest;
}) {
  const app = request.appName?.trim() || "the app";
  const open = () => {
    void readLocalApi()
      ?.shell.openExternal(request.url)
      .catch(() => {
        // A refused or failed open leaves the URL visible below, so the person can still reach it.
      });
  };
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
          Waiting for you - this is not a temporary error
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
