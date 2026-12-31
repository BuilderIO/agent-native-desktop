import { useGT } from "gt-react";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { useQuietThreadShell } from "~/state/entities";
import { useContext } from "react";
import { ModBatchRow } from "./ModManageMenu";
import { Clock3Icon, SquareIcon } from "lucide-react";
import { observeVisibleAnimation } from "~/lib/visibleAnimation";
import { Button } from "../ui/button";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";

/** What the agent needs from the person before it can go on. */
export function useWaitingOnYou(chat: ScopedThreadRef | undefined) {
  const gt = useGT();
  const shell = useQuietThreadShell(chat ?? null);
  if (shell?.hasPendingApprovals) return { label: gt`Waiting for approval`, action: gt`Review` };
  if (shell?.hasPendingUserInput) return { label: gt`Waiting for your answer`, action: gt`Answer` };
}

/** The Store and the conversation follow the same agent, including requests for input. */
export function useRepairPhase(
  chat: ScopedThreadRef | undefined,
  applying: boolean,
  stopping = false,
) {
  const gt = useGT();
  const waiting = useWaitingOnYou(stopping ? undefined : chat);
  if (stopping) return { label: gt`Stopping…`, paused: false };
  if (!chat) return;
  if (waiting) return { label: waiting.label, paused: true };
  return {
    label: applying ? gt`Applying the fix` : gt`Resolving conflict with agent`,
    paused: false,
  };
}

export function ReviewedProgress({
  label,
  name,
  onCancel,
  actionLabel,
  detail,
}: {
  label: string;
  actionLabel?: string;
  detail?: string | undefined;
  name: string;
  onCancel?: (() => void) | undefined;
}) {
  const gt = useGT();
  const batch = useContext(ModBatchRow);
  const status = gt`${{ action: label }} ${{ name }}`;
  const cancel = gt`Cancel ${{ name }}`;
  return (
    <Tooltip>
      <TooltipTrigger
        render={<span className="group/progress inline-grid shrink-0 place-items-center" />}
      >
        {/* Reserve the localized pill's exact size even when its label exceeds the minimum. */}
        <Button
          render={<span />}
          aria-hidden
          size="store-pill"
          variant="store-get"
          className="invisible col-start-1 row-start-1"
        >
          {actionLabel ?? gt`Get`}
        </Button>
        <span
          role="progressbar"
          aria-label={status}
          aria-description={detail}
          className="pointer-events-none relative z-10 col-start-1 row-start-1"
        >
          {batch?.queued ? (
            <Clock3Icon aria-hidden className="size-4 text-muted-foreground" />
          ) : (
            <svg
              aria-hidden
              ref={observeVisibleAnimation}
              className="size-6 motion-safe:visible-animate-spin"
              viewBox="0 0 28 28"
              fill="none"
              stroke="currentColor"
              strokeWidth="2.5"
            >
              <circle cx="14" cy="14" r="11.5" opacity=".2" />
              <circle cx="14" cy="14" r="11.5" strokeLinecap="round" strokeDasharray="24 73" />
            </svg>
          )}
        </span>
        {onCancel && (
          <Button
            variant="ghost"
            size="icon-sm-pill"
            className="col-start-1 row-start-1"
            aria-label={cancel}
            onClick={(event) => {
              if (event.detail < 2) onCancel();
            }}
          >
            <SquareIcon
              aria-hidden
              className="size-2 fill-current opacity-0 group-has-[button:hover]/progress:opacity-100 group-focus-within/progress:opacity-100 pointer-coarse:opacity-100 motion-safe:transition-opacity"
            />
          </Button>
        )}
      </TooltipTrigger>
      <TooltipPopup>
        {detail ?? status}
        {onCancel && <div>{cancel}</div>}
      </TooltipPopup>
    </Tooltip>
  );
}
