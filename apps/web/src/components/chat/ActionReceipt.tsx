import {
  AppIcon,
  peekWorkspaceAppView,
  readWorkspaceAppPane,
  useWorkspaceAppEntries,
} from "@agent-native/shell";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import {
  actionReceiptGroupCopy,
  actionReceiptUndoMessage,
  undoActionReceipts,
  type ReceiptRow,
  type ReceiptSource,
} from "@t3tools/client-runtime/work-log/action-receipt";
import { IconApps, IconArrowBackUp, IconCheck, IconChevronDown } from "@tabler/icons-react";
import { useGT, useMessages } from "gt-react";
import { use, useState } from "react";

import { resolveOriginAppLabel } from "../../lib/originAppLabel";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { Button } from "../ui/button";
import { Spinner } from "../ui/spinner";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { TimelineRowCtx } from "./timelineRowContext";

/** What an app action changed, and its Undo. */
export function ActionReceiptRow(props: ReceiptRow) {
  const resolve = useMessages();
  const { receipt, additionalReceipts } = props;
  const sources = [props, ...(additionalReceipts ?? [])];
  const entry = resolveOriginAppLabel(useWorkspaceAppEntries(), receipt.appId);
  const group =
    additionalReceipts === undefined
      ? undefined
      : actionReceiptGroupCopy(sources, entry?.displayName, resolve);
  const gt = useGT();
  const { activeThreadEnvironmentId, canOperateThread, onSendAppMessage, threadRef } =
    use(TimelineRowCtx);
  const [expanded, setExpanded] = useState(false);
  const undo = receipt.undo;
  const prompt = undo !== undefined && "prompt" in undo ? undo.prompt : undefined;
  const canUndo =
    canOperateThread &&
    undo !== undefined &&
    (prompt === undefined || onSendAppMessage !== undefined);
  const undoReceipt = useAtomCommand(serverEnvironment.undoActionReceipt, {
    reportFailure: false,
    reportDefect: false,
  });
  const [running, setRunning] = useState(false);
  const [undone, setUndone] = useState<ReadonlyArray<ReceiptSource["target"]["itemId"]>>([]);
  const [failures, setFailures] = useState<
    Awaited<ReturnType<typeof undoActionReceipts>>["failures"]
  >([]);
  const pending = sources.filter(
    (source) => !source.undone && !undone.includes(source.target.itemId),
  );
  const [asked, setAsked] = useState(false);
  const [promptError, setPromptError] = useState<string | null>(null);
  const done = prompt === undefined ? pending.length === 0 : asked;
  const run = async () => {
    setRunning(true);
    if (prompt !== undefined && onSendAppMessage !== undefined) {
      setPromptError(null);
      const message = actionReceiptUndoMessage(receipt, prompt, resolve);
      try {
        await onSendAppMessage(message.text, threadRef ?? undefined, message.context);
        setAsked(true);
      } catch (cause) {
        setPromptError((cause instanceof Error && cause.message) || gt("Could not undo"));
      }
      setRunning(false);
      return;
    }
    setFailures([]);
    const result = await undoActionReceipts(
      pending,
      async (target) => {
        const outcome = await undoReceipt({
          environmentId: activeThreadEnvironmentId,
          input: target,
        });
        if (outcome._tag === "Failure") throw squashAtomCommandFailure(outcome);
        const { app, appUrl, action } = outcome.value;
        if (peekWorkspaceAppView()?.appId === app)
          void readWorkspaceAppPane({ app, baseUrl: appUrl, toolDone: action });
        return null;
      },
      gt("Could not undo"),
    );
    setUndone((saved) => [...saved, ...result.undone]);
    setFailures(result.failures);
    setRunning(false);
  };
  const errors = failures.filter(({ source }) =>
    pending.some((item) => item.target.itemId === source.target.itemId),
  );
  const undoLabel =
    prompt === undefined
      ? done
        ? gt("Undone", { $context: "a change was reversed" })
        : ((additionalReceipts === undefined ? undo?.label : undefined) ?? gt("Undo"))
      : done
        ? gt("Asked to undo")
        : gt("Ask to undo");
  const icon = entry ? (
    <AppIcon entry={entry} size={15} className="shrink-0" />
  ) : (
    <IconApps aria-hidden="true" size={15} className="shrink-0" />
  );
  return (
    <div className="flex flex-wrap items-center gap-2 px-1 py-0.5">
      <div
        data-testid="action-receipt"
        className="inline-flex h-7 max-w-full items-center gap-1 rounded-lg border border-border bg-card px-1 text-sm text-muted-foreground"
      >
        {group === undefined ? (
          <span className="flex min-w-0 items-center gap-1.5 px-1.5">
            {icon}
            <span className="truncate">{receipt.label}</span>
          </span>
        ) : (
          <div className="min-w-0 overflow-hidden">
            <Button
              size="compact"
              variant="ghost-muted"
              className="max-w-full"
              aria-expanded={expanded}
              onClick={() => setExpanded(!expanded)}
            >
              {icon}
              <span className="truncate">{group.label}</span>
              <IconChevronDown aria-hidden="true" className={expanded ? "rotate-180" : undefined} />
            </Button>
          </div>
        )}
        {canUndo && (
          <Tooltip>
            <TooltipTrigger
              render={
                <Button
                  size="icon-micro"
                  variant="ghost-muted"
                  aria-label={undoLabel}
                  disabled={done || running}
                  aria-busy={running}
                  onClick={() => void run()}
                />
              }
            >
              {running ? (
                <Spinner />
              ) : done ? (
                <IconCheck aria-hidden="true" />
              ) : (
                <IconArrowBackUp aria-hidden="true" />
              )}
            </TooltipTrigger>
            <TooltipPopup>{undoLabel}</TooltipPopup>
          </Tooltip>
        )}
      </div>
      {canOperateThread && group?.undoNotice !== undefined && (
        <p className="basis-full text-sm text-muted-foreground">{group.undoNotice}</p>
      )}
      {expanded && additionalReceipts !== undefined && (
        <ul className="basis-full list-disc space-y-1 pl-6 text-sm text-muted-foreground">
          {sources.map((source) => (
            <li key={source.target.itemId}>{source.receipt.label}</li>
          ))}
        </ul>
      )}
      {promptError !== null && (
        <span role="alert" className="basis-full text-sm text-muted-foreground">
          {promptError}
        </span>
      )}
      {errors.length > 0 && (
        <div role="alert" className="basis-full space-y-1 text-sm text-muted-foreground">
          {sources.length > 1 && (
            <p>
              {gt("Could not undo {failed} of {total} changes", {
                failed: errors.length,
                total: sources.length,
              })}
            </p>
          )}
          {errors.map(({ source, error }) => (
            <p key={source.target.itemId}>
              {sources.length > 1
                ? gt("{change}: {error}", { change: source.receipt.label, error })
                : error}
            </p>
          ))}
        </div>
      )}
    </div>
  );
}
