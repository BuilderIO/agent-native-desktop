import type { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import { useGT } from "gt-react";
import { SquareIcon } from "lucide-react";
import { useEffect, useState } from "react";

import {
  useComputerUseFrameUrl,
  useComputerUseSession,
  useComputerUseStopRequested,
} from "~/state/computerUse";
import { useStableCallback } from "~/hooks/useStableCallback";
import { registerCommands } from "~/shortcuts/dispatcher";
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
  const frameUrl = useComputerUseFrameUrl(environmentId, threadId, session?.frameSeq ?? 0);
  const actions = useComputerUseActions(environmentId);
  const [failedFrameSeq, setFailedFrameSeq] = useState<number | null>(null);
  const visible =
    session !== null && session.armed && session.status !== "stopped" && !stopRequested;
  const stop = useStableCallback(() => {
    dismissComputerUseCard(scopedThreadKey(scopeThreadRef(environmentId, threadId)));
    void actions.stop(threadId);
    onInterruptTurn();
  });
  // Capture phase: the composer or terminal has focus while the agent works.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- holds the Stop shortcut's command-registry entry while the strip is visible
  useEffect(() => {
    if (!visible) return;
    return registerCommands(
      {
        "computerUse.stop": (event) => {
          event.preventDefault();
          stop();
        },
      },
      { capture: true },
    );
  }, [visible, stop]);
  if (!visible) return null;
  const detail = [session.app, session.lastAction].filter((part) => part).join(" · ");
  const showFrame =
    frameUrl !== null &&
    session.status === "active" &&
    session.frameSeq > 0 &&
    failedFrameSeq !== session.frameSeq;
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
                src={frameUrl}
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
