import {
  AppIcon,
  peekWorkspaceAppView,
  readWorkspaceAppPane,
  useWorkspaceAppEntries,
} from "@agent-native/shell";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import type { ReceiptSource } from "@t3tools/client-runtime/work-log/action-receipt";
import { IconApps, IconArrowBackUp, IconCheck, IconMessage } from "@tabler/icons-react";
import { useGT } from "gt-react";
import { use, useState } from "react";

import { resolveOriginAppLabel } from "../../lib/originAppLabel";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { Button } from "../ui/button";
import { Spinner } from "../ui/spinner";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { TimelineRowCtx } from "./timelineRowContext";

/** What an app action changed, and its Undo. */
export function ActionReceiptRow(props: ReceiptSource) {
  const { receipt } = props;
  const entry = resolveOriginAppLabel(useWorkspaceAppEntries(), receipt.appId);
  const { canOperateThread } = use(TimelineRowCtx);
  return (
    <div className="flex flex-wrap items-center gap-2 px-1 py-0.5">
      <span
        data-testid="action-receipt"
        className="inline-flex h-7 max-w-full items-center gap-1.5 rounded-lg border border-border bg-card px-2.5 text-sm text-muted-foreground"
      >
        {entry ? (
          <AppIcon entry={entry} size={15} className="shrink-0" />
        ) : (
          <IconApps aria-hidden="true" size={15} className="shrink-0" />
        )}
        <span className="truncate">{receipt.label}</span>
      </span>
      {receipt.undo === undefined || !canOperateThread ? null : "prompt" in receipt.undo ? (
        <AskToUndo undo={receipt.undo} />
      ) : (
        <InstantUndo label={receipt.undo.label} target={props.target} undone={props.undone} />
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
  target,
  undone,
}: {
  readonly label: string | undefined;
  readonly target: ReceiptSource["target"];
  readonly undone: boolean;
}) {
  const gt = useGT();
  const { activeThreadEnvironmentId } = use(TimelineRowCtx);
  const undoReceipt = useAtomCommand(serverEnvironment.undoActionReceipt, {
    reportFailure: false,
    reportDefect: false,
  });
  const { phase, error, run } = usePillAction(async () => {
    const result = await undoReceipt({ environmentId: activeThreadEnvironmentId, input: target });
    if (result._tag === "Failure") throw squashAtomCommandFailure(result);
    const { app, appUrl, action } = result.value;
    if (peekWorkspaceAppView()?.appId === app)
      void readWorkspaceAppPane({ app, baseUrl: appUrl, toolDone: action });
  });
  const done = undone || phase === "done";
  return (
    <>
      <Button
        size="sm-pill"
        variant="outline"
        disabled={done || phase === "running"}
        aria-busy={phase === "running"}
        onClick={() => void run()}
      >
        {phase === "running" ? (
          <Spinner />
        ) : done ? (
          <IconCheck aria-hidden="true" />
        ) : (
          <IconArrowBackUp aria-hidden="true" />
        )}
        {done ? gt("Undone", { $context: "a change was reversed" }) : (label ?? gt("Undo"))}
      </Button>
      <UndoError error={error} />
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
