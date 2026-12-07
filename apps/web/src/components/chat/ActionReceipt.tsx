import { AppIcon, useWorkspaceAppEntries } from "@agent-native/shell";
import type { ReceiptUndo } from "@t3tools/client-runtime/work-log/action-receipt";
import type { ActionReceipt } from "@t3tools/contracts";
import { IconApps, IconArrowBackUp, IconCheck } from "@tabler/icons-react";
import { useGT } from "gt-react";
import { createContext, use, useState } from "react";

import { resolveOriginAppLabel } from "../../lib/originAppLabel";
import { Button } from "../ui/button";
import { Spinner } from "../ui/spinner";
import { toastManager } from "../ui/toast";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { TimelineRowCtx } from "./timelineRowContext";

/** Where each run's Undo shows, by timeline entry id. Empty in read-only views. */
export const ReceiptUndosContext = createContext<ReadonlyMap<string, ReceiptUndo>>(new Map());

/** What an app action changed, as one compact line. */
export function ActionReceiptRow({
  id,
  receipt,
}: {
  readonly id: string;
  readonly receipt: ActionReceipt;
}) {
  const entry = resolveOriginAppLabel(useWorkspaceAppEntries(), receipt.appId);
  return (
    <div className="px-1 py-0.5">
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
      <ActionUndo entryId={id} />
    </div>
  );
}

export function ActionUndo({ entryId }: { readonly entryId: string }) {
  const undo = use(ReceiptUndosContext).get(entryId);
  const { canOperateThread, onSendAppMessage, threadRef } = use(TimelineRowCtx);
  if (undo === undefined || !canOperateThread || onSendAppMessage === undefined) return null;
  return (
    <UndoPill
      key={`${undo.state}:${undo.prompt}`}
      undo={undo}
      onUndo={() => onSendAppMessage(undo.prompt, threadRef ?? undefined)}
    />
  );
}

function UndoPill({
  undo,
  onUndo,
}: {
  readonly undo: ReceiptUndo;
  readonly onUndo: () => Promise<void>;
}) {
  const gt = useGT();
  // "sent" holds until the request shows up in the chat, which can wait behind a running turn.
  const [phase, setPhase] = useState<"idle" | "sending" | "sent">("idle");
  const run = async () => {
    setPhase("sending");
    try {
      await onUndo();
      setPhase("sent");
    } catch (cause) {
      setPhase("idle");
      toastManager.add({
        type: "error",
        title: gt("Could not undo"),
        description: cause instanceof Error ? cause.message : undefined,
      });
    }
  };
  const undone = undo.state === "undone";
  const pending = phase !== "idle" || undo.state === "requested";
  return (
    <div className="mt-2">
      <Tooltip>
        <TooltipTrigger
          render={
            <Button
              size="sm-pill"
              variant="outline"
              disabled={undone || pending}
              aria-busy={pending}
              onClick={() => void run()}
            />
          }
        >
          {phase === "sending" ? (
            <Spinner />
          ) : undone ? (
            <IconCheck aria-hidden="true" />
          ) : (
            <IconArrowBackUp aria-hidden="true" />
          )}
          {undone
            ? gt("Undone", { $context: "a change was reversed" })
            : (undo.label ?? gt("Undo"))}
        </TooltipTrigger>
        {/* The prompt is what a click sends, so it can be read first. */}
        <TooltipPopup>{undo.prompt}</TooltipPopup>
      </Tooltip>
    </div>
  );
}
