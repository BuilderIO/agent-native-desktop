import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import type {
  BrowserApprovalDecision,
  BrowserPendingApproval,
} from "@t3tools/contracts/browserApproval";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { useGT, useMessages } from "gt-react";
import { type ReactNode, useEffect, useRef } from "react";

import { useBrowserPendingApproval } from "~/state/browserApprovals";
import { Alert, AlertDescription, AlertTitle } from "../ui/alert";
import { Button } from "../ui/button";
import { browserApprovalChoices, cardMayTakeFocusFrom } from "./browserApprovalCard.logic";
import { PreviewFaviconIcon } from "./PreviewFaviconIcon";
import { useBrowserApprovalActions } from "./useBrowserApprovalActions";

const CHOICE_VARIANT = {
  primary: "default",
  secondary: "outline",
  quiet: "ghost-muted",
} as const;

/** The question the browser's agent is blocked on, over the page of the tab it is working in. */
export function BrowserApprovalCard({
  environmentId,
  threadId,
}: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
}) {
  const approval = useBrowserPendingApproval(environmentId, threadId);
  const actions = useBrowserApprovalActions(environmentId);
  if (approval === null) return null;
  return (
    <BrowserApprovalPrompt
      key={approval.approvalId}
      approval={approval}
      icon={
        <PreviewFaviconIcon
          threadRef={scopeThreadRef(environmentId, threadId)}
          url={`https://${approval.site}`}
          className="size-4"
        />
      }
      onDecide={(decision) => void actions.respond(threadId, approval.approvalId, decision)}
    />
  );
}

export function BrowserApprovalPrompt({
  approval,
  icon,
  onDecide,
}: {
  readonly approval: BrowserPendingApproval;
  readonly icon: ReactNode;
  readonly onDecide: (decision: BrowserApprovalDecision) => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const cardRef = useRef<HTMLDivElement | null>(null);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- focuses the card when it appears so Escape reaches it, unless the user is typing elsewhere
  useEffect(() => {
    const card = cardRef.current;
    if (card && cardMayTakeFocusFrom(card.ownerDocument.activeElement, card.ownerDocument.body)) {
      card.focus({ preventScroll: true });
    }
  }, []);

  const { kind, site } = approval;
  return (
    <div className="pointer-events-none absolute inset-x-3 top-3 z-40 flex justify-center">
      <div
        ref={cardRef}
        tabIndex={-1}
        data-browser-approval={kind}
        className="pointer-events-auto w-[min(26rem,100%)] outline-none transition-[opacity,translate] duration-200 ease-drawer starting:-translate-y-2 starting:opacity-0 motion-reduce:transition-none motion-reduce:starting:translate-y-0 motion-reduce:starting:opacity-100"
        onKeyDown={(event) => {
          if (event.key !== "Escape" || event.nativeEvent.isComposing) return;
          event.preventDefault();
          event.stopPropagation();
          onDecide("deny");
        }}
      >
        <Alert
          variant={kind === "action" ? "warning" : "info"}
          surface="glass"
          controlAlignment="first-line"
        >
          {icon}
          <AlertTitle>
            {kind === "action"
              ? gt`Approve this step?`
              : kind === "site"
                ? gt`Let the agent use ${{ site }}?`
                : gt`Fill your saved login for ${{ site }}?`}
          </AlertTitle>
          <AlertDescription>
            {kind === "action" ? (
              <div className="flex min-w-0 flex-col gap-0.5">
                <span className="truncate">{site}</span>
                <span className="line-clamp-2 break-words font-medium text-foreground">
                  {approval.summary}
                </span>
              </div>
            ) : null}
            {kind === "credential" ? (
              <div className="flex min-w-0 flex-col gap-0.5">
                {approval.detail ? (
                  <span className="truncate font-medium text-foreground">{approval.detail}</span>
                ) : null}
                <span>{gt`The agent never sees your password.`}</span>
              </div>
            ) : null}
            <div className="flex flex-wrap items-center justify-end gap-1.5">
              {browserApprovalChoices(kind).map((choice) => (
                <Button
                  key={choice.decision}
                  size="xs"
                  variant={CHOICE_VARIANT[choice.emphasis]}
                  className={choice.emphasis === "quiet" ? "me-auto" : undefined}
                  onClick={() => onDecide(choice.decision)}
                >
                  {m(choice.label)}
                </Button>
              ))}
            </div>
          </AlertDescription>
        </Alert>
      </div>
    </div>
  );
}
