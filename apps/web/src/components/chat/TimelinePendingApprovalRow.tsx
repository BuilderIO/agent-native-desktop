import type { WorkEntryIconName } from "@t3tools/client-runtime/work-log/entry-icon";
import {
  FULL_ACCESS_OVERRIDE_QUESTION,
  fullAccessOverrideExplanation,
  PUSH_HOOKS_APPROVAL_LABEL,
  PUSH_HOOKS_APPROVAL_QUESTION,
} from "@t3tools/client-runtime/state/thread-requests";
import { splitApprovalSummaryDetail } from "@t3tools/shared/appActionApproval";
import { msg, T, useMessages, type Msg } from "gt-react";
import { ShieldIcon } from "lucide-react";
import { memo, use, useState } from "react";
import { LauncherSideChatContext } from "~/lib/appLauncher";
import { type PendingApproval } from "../../session-logic";
import { InlineButton } from "../ui/button";
import { Popover, PopoverPopup, PopoverTrigger } from "../ui/popover";
import { ApprovalText } from "./ApprovalText";
import { ComposerPendingApprovalActions } from "./ComposerPendingApprovalActions";
import { PushHooksApprovalDetails } from "./PushHooksApprovalDetails";
import { ToolActivityIconView } from "./TimelineToolActivityIcon";
import { TimelineRowCtx } from "./timelineRowContext";
import { launcherApprovalPaths, modCommandSummary } from "../launcher/approvalPaths";
import {
  TimelineApprovalRow,
  TimelineApprovalBody,
  TimelineApprovalSecondary,
  TimelineApprovalTitle,
} from "./TimelineApproval";

const APPROVAL_PRESENTATION = {
  command: {
    icon: "terminal",
    label: msg("Command approval"),
    detailLabel: msg({ context: "noun, shell command awaiting approval" })`Command`,
  },
  "file-change": {
    icon: "square-pen",
    label: msg("File change approval"),
    detailLabel: msg("File change"),
  },
  "file-read": { icon: "eye", label: msg("File read approval"), detailLabel: msg("File to read") },
  permission: {
    icon: "wrench",
    label: msg("App permission approval"),
    detailLabel: msg("Permission request"),
  },
  "mcp-elicitation": {
    icon: "hammer",
    label: msg("App access approval"),
    detailLabel: msg("App access request"),
  },
} satisfies Record<
  PendingApproval["requestKind"],
  { icon: WorkEntryIconName; label: string; detailLabel: string | Msg }
>;

export const TimelinePendingApprovalRow = memo(function TimelinePendingApprovalRow({
  approval,
}: {
  approval: PendingApproval;
}) {
  const {
    respondingRequestIds,
    canOperateThread,
    onRespondToApproval,
    workspaceRoot,
    activeThreadEnvironmentId,
  } = use(TimelineRowCtx);
  const docked = use(LauncherSideChatContext);
  const relative =
    docked && approval.requestKind === "file-change"
      ? launcherApprovalPaths(approval.detail, workspaceRoot)
      : undefined;
  const m = useMessages();
  const inspection =
    approval.requestKind === "command" && modCommandSummary(approval.detail, workspaceRoot, m);
  const parsedSummary = inspection
    ? { summary: inspection, rawDetail: approval.detail }
    : relative
      ? null
      : splitApprovalSummaryDetail(approval.detail);
  const hasCollapsibleDetail = Boolean(relative || parsedSummary);
  const [expanded, setExpanded] = useState(false);
  const presentation = APPROVAL_PRESENTATION[approval.requestKind];
  // Agent-Native's own question reads as the app asking: a plain sentence, then what it names.
  const { pushHooks } = approval;
  const label = pushHooks ? PUSH_HOOKS_APPROVAL_LABEL : presentation.label;
  const canRespond = approval.responseCapability === "live";
  return (
    <TimelineApprovalRow
      role="group"
      aria-label={m(label)}
      data-v2-item-type="approval_request"
      wrapLabel
      icon={
        <ToolActivityIconView
          icon={undefined}
          fallbackName={pushHooks ? "terminal" : presentation.icon}
          className="block size-4 shrink-0 stroke-2 text-icon-muted"
          muted
        />
      }
      label={
        pushHooks ? (
          <span className="block min-w-0 text-foreground select-text! wrap-anywhere">
            {m(PUSH_HOOKS_APPROVAL_QUESTION)}
          </span>
        ) : parsedSummary ? (
          <div className="min-w-0">
            <TimelineApprovalTitle
              aria-label={m(presentation.detailLabel)}
              data-approval-detail={expanded ? "complete" : "summary"}
            >
              {parsedSummary.summary}
            </TimelineApprovalTitle>
            {expanded ? (
              <code
                className="mt-1.5 block max-h-40 min-w-0 overflow-auto whitespace-pre-wrap font-mono text-xs leading-5 text-muted-foreground select-text! wrap-anywhere [scrollbar-width:thin] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/70"
                tabIndex={0}
              >
                {parsedSummary.rawDetail}
              </code>
            ) : null}
          </div>
        ) : relative && !expanded ? (
          <code
            aria-label={m(presentation.detailLabel)}
            className="block max-h-40 min-w-0 overflow-auto whitespace-pre-wrap font-mono text-xs leading-5 text-foreground select-text! wrap-anywhere [scrollbar-width:thin] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/70"
            data-approval-detail="relative"
            tabIndex={0}
          >
            {relative}
          </code>
        ) : (
          <ApprovalText
            text={approval.detail || m(presentation.label)}
            label={m(presentation.detailLabel)}
          />
        )
      }
    >
      <TimelineApprovalBody>
        {pushHooks ? <PushHooksApprovalDetails pushHooks={pushHooks} /> : null}
        {!pushHooks && hasCollapsibleDetail ? (
          <InlineButton
            tone="muted"
            className="self-start"
            aria-expanded={expanded}
            onClick={() => setExpanded(!expanded)}
          >
            {expanded ? m(msg("Hide details")) : m(msg("Show details"))}
          </InlineButton>
        ) : null}
        {approval.appName ? (
          <TimelineApprovalSecondary>{approval.appName}</TimelineApprovalSecondary>
        ) : null}
        {approval.reason ? (
          <TimelineApprovalSecondary>{approval.reason}</TimelineApprovalSecondary>
        ) : null}
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
          {canRespond ? (
            <>
              <span className="inline-flex items-center gap-1 text-warning">
                <ShieldIcon aria-hidden className="size-3 shrink-0" />
                <T>Waiting for approval</T>
              </span>
              {onRespondToApproval ? (
                <div className="flex flex-wrap items-center gap-2">
                  <ComposerPendingApprovalActions
                    environmentId={activeThreadEnvironmentId}
                    requestId={approval.requestId}
                    disabled={!canOperateThread}
                    isResponding={respondingRequestIds.includes(approval.requestId)}
                    canRespond={canRespond}
                    options={approval.options}
                    onRespondToApproval={onRespondToApproval}
                  />
                </div>
              ) : null}
            </>
          ) : (
            <span className="text-warning">
              <T>Provider process is gone. Interrupt or restart the run to respond.</T>
            </span>
          )}
          {approval.fullAccessOverride ? (
            <Popover>
              <PopoverTrigger openOnHover render={<InlineButton tone="muted" />}>
                {m(FULL_ACCESS_OVERRIDE_QUESTION)}
              </PopoverTrigger>
              <PopoverPopup
                aria-label={m(FULL_ACCESS_OVERRIDE_QUESTION)}
                tooltipStyle
                side="top"
                className="max-w-[min(22rem,calc(100vw-2rem))] whitespace-normal"
              >
                {fullAccessOverrideExplanation(approval.fullAccessOverride, m)}
              </PopoverPopup>
            </Popover>
          ) : null}
        </div>
      </TimelineApprovalBody>
    </TimelineApprovalRow>
  );
});
