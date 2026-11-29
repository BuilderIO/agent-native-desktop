import { COMPUTER_USE_FRAME_ROUTE, type EnvironmentId, type ThreadId } from "@t3tools/contracts";
import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import { useGT } from "gt-react";
import { SquareIcon } from "lucide-react";
import { useState } from "react";

import { useComputerUseSession, useComputerUseStopRequested } from "~/state/computerUse";
import { useEnvironmentHttpBaseUrl } from "~/state/environments";
import { Alert, AlertAction, AlertDescription } from "../ui/alert";
import { Button } from "../ui/button";
import { dismissComputerUseCard } from "./computerUseCardDismissals";
import { useComputerUseActions } from "./useComputerUseActions";

/**
 * Pinned above the timeline for as long as an agent may act on this Mac. Stop also ends the
 * thread's turn so the agent does not keep reaching for the computer.
 */
export function ComputerUseStrip({
  environmentId,
  threadId,
  onInterruptTurn,
}: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly onInterruptTurn: () => void;
}) {
  const gt = useGT();
  const session = useComputerUseSession(environmentId, threadId);
  const stopRequested = useComputerUseStopRequested(environmentId, threadId);
  const httpBaseUrl = useEnvironmentHttpBaseUrl(environmentId);
  const actions = useComputerUseActions(environmentId);
  const [failedFrameSeq, setFailedFrameSeq] = useState<number | null>(null);
  if (session === null || !session.armed || session.status === "stopped" || stopRequested) {
    return null;
  }
  const detail = [session.app, session.lastAction].filter((part) => part).join(" · ");
  const showFrame =
    httpBaseUrl !== null &&
    session.status === "active" &&
    session.frameSeq > 0 &&
    failedFrameSeq !== session.frameSeq;
  const stop = () => {
    dismissComputerUseCard(scopedThreadKey(scopeThreadRef(environmentId, threadId)));
    void actions.stop(threadId);
    onInterruptTurn();
  };
  return (
    <div className="pointer-events-auto mx-auto w-fit max-w-[min(48rem,calc(100%-2rem))] pt-3">
      <Alert variant="info" surface="glass" data-computer-use-strip={session.status}>
        <span
          role="img"
          aria-label={session.status === "active" ? gt("Active") : gt("Allowed")}
          className="mt-1 block size-2.5 rounded-full bg-info"
        />
        <AlertDescription>
          <div className="flex items-center gap-3">
            {showFrame ? (
              <img
                alt=""
                src={`${httpBaseUrl}${COMPUTER_USE_FRAME_ROUTE}?threadId=${encodeURIComponent(threadId)}&seq=${session.frameSeq}`}
                className="h-9 w-14 shrink-0 rounded-sm border object-cover"
                onError={() => setFailedFrameSeq(session.frameSeq)}
              />
            ) : null}
            <div className="min-w-0">
              <p className="font-medium text-foreground">
                {session.status === "waiting"
                  ? gt("Agent is waiting for your answer")
                  : gt("Agent is controlling your computer")}
              </p>
              {detail ? <p className="truncate text-muted-foreground">{detail}</p> : null}
            </div>
          </div>
        </AlertDescription>
        <AlertAction>
          <Button variant="destructive-outline" size="sm" onClick={stop}>
            <SquareIcon aria-hidden="true" />
            {gt("Stop")}
          </Button>
        </AlertAction>
      </Alert>
    </div>
  );
}
