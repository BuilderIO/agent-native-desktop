import {
  AppIcon,
  peekWorkspaceAppView,
  readWorkspaceAppPane,
  useWorkspaceAppEntries,
} from "@agent-native/shell";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import {
  actionReceiptGroupCopy,
  undoActionReceipts,
  type ReceiptRow,
  type ReceiptSource,
} from "@t3tools/client-runtime/work-log/action-receipt";
import {
  IconApps,
  IconArrowBackUp,
  IconCheck,
  IconChevronDown,
  IconMessage,
} from "@tabler/icons-react";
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
  const { canOperateThread } = use(TimelineRowCtx);
  const [expanded, setExpanded] = useState(false);
  const icon = entry ? (
    <AppIcon entry={entry} size={15} className="shrink-0" />
  ) : (
    <IconApps aria-hidden="true" size={15} className="shrink-0" />
  );
  return (
    <div className="flex flex-wrap items-center gap-2 px-1 py-0.5">
      {group === undefined ? (
        <span
          data-testid="action-receipt"
          className="inline-flex h-7 max-w-full items-center gap-1.5 rounded-lg border border-border bg-card px-2.5 text-sm text-muted-foreground"
        >
          {icon}
          <span className="truncate">{receipt.label}</span>
        </span>
      ) : (
        <Button
          data-testid="action-receipt"
          size="sm"
          variant="outline"
          aria-expanded={expanded}
          onClick={() => setExpanded(!expanded)}
        >
          {icon}
          <span className="truncate">{group.label}</span>
          <IconChevronDown aria-hidden="true" className={expanded ? "rotate-180" : undefined} />
        </Button>
      )}
      {receipt.undo === undefined || !canOperateThread ? null : "prompt" in receipt.undo ? (
        <AskToUndo undo={receipt.undo} />
      ) : (
        <InstantUndo
          label={additionalReceipts === undefined ? receipt.undo.label : undefined}
          sources={sources}
        />
      )}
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
    </div>
  );
}

function usePillAction(action: () => Promise<void>) {
  const gt = useGT();
  const [phase, setPhase] = useState<"idle" | "running" | "done">("idle");
  const [error, setError] = useState<string | null>(null);
  const run = async () => {
    setPhase("running");
    setError(null);
    try {
      await action();
      setPhase("done");
    } catch (cause) {
      setPhase("idle");
      setError((cause instanceof Error && cause.message) || gt("Could not undo"));
    }
  };
  return { phase, error, run };
}

function UndoError({ error }: { readonly error: string | null }) {
  return error === null ? null : (
    <span role="alert" className="min-w-0 text-sm text-muted-foreground">
      {error}
    </span>
  );
}

/** Runs the app's own inverse action. It reads "Undone" only once the app reported success. */
function InstantUndo({
  label,
  sources,
}: {
  readonly label: string | undefined;
  readonly sources: ReadonlyArray<ReceiptSource>;
}) {
  const gt = useGT();
  const { activeThreadEnvironmentId } = use(TimelineRowCtx);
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
  const done = pending.length === 0;
  const run = async () => {
    setRunning(true);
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
  return (
    <>
      <Button
        size="sm-pill"
        variant="outline"
        disabled={done || running}
        aria-busy={running}
        onClick={() => void run()}
      >
        {running ? (
          <Spinner />
        ) : done ? (
          <IconCheck aria-hidden="true" />
        ) : (
          <IconArrowBackUp aria-hidden="true" />
        )}
        {done ? gt("Undone", { $context: "a change was reversed" }) : (label ?? gt("Undo"))}
      </Button>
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
    </>
  );
}

/** For a change with no inverse action. The agent may not manage it, so this never reads "Undone". */
function AskToUndo({
  undo,
}: {
  readonly undo: { readonly label?: string; readonly prompt: string };
}) {
  const gt = useGT();
  const { onSendAppMessage, threadRef } = use(TimelineRowCtx);
  const { phase, error, run } = usePillAction(async () => {
    await onSendAppMessage?.(undo.prompt, threadRef ?? undefined);
  });
  if (onSendAppMessage === undefined) return null;
  return (
    <>
      <Tooltip>
        <TooltipTrigger
          render={
            <Button
              size="sm-pill"
              variant="outline"
              disabled={phase !== "idle"}
              aria-busy={phase === "running"}
              onClick={() => void run()}
            />
          }
        >
          {phase === "running" ? (
            <Spinner />
          ) : phase === "done" ? (
            <IconCheck aria-hidden="true" />
          ) : (
            <IconMessage aria-hidden="true" />
          )}
          {phase === "done" ? gt("Asked to undo") : (undo.label ?? gt("Ask to undo"))}
        </TooltipTrigger>
        {/* The prompt is what a click sends, so it can be read first. */}
        <TooltipPopup>{undo.prompt}</TooltipPopup>
      </Tooltip>
      <UndoError error={error} />
    </>
  );
}
