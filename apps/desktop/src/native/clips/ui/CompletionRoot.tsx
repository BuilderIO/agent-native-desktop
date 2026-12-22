// oxlint-disable effecttsgo/global-timers -- the copy announcement pause is a plain UI timer, not an Effect service.
import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { bridge } from "./controller.ts";
import { completionActionCopy } from "./i18n/completion-en-US.ts";
import {
  createCompletionCardActions,
  type CompletionCardAction,
  type CompletionCardActionResult,
} from "./lib/pill-completion-actions.ts";
import { CompletionCard } from "./overlays/CompletionCard.tsx";
import type { PillDoneStage } from "./lib/pill-completion.ts";

export type CompletionState = {
  doneStage?: PillDoneStage;
  durationMs?: number;
  viewUrl?: string | null;
  savedLocally?: boolean;
  uploadProgress?: number;
};

/**
 * Source overlays/record-pill.tsx:733-746 picks the failure sentence from the
 * action's stage and the action the user picked. A copy or open that never ran
 * gets its own sentence; a close that failed after a copy or an open says so.
 */
export function completionActionFailureMessage(
  result: Extract<CompletionCardActionResult, { status: "failed" }>,
  action: CompletionCardAction,
): string {
  if (result.stage === "copy") return completionActionCopy.copyFailed;
  if (result.stage === "open") return completionActionCopy.openFailed;
  if (action === "copy") return completionActionCopy.dismissAfterCopy;
  if (action === "open") return completionActionCopy.dismissAfterOpen;
  return completionActionCopy.dismissFailed;
}

const COPY_ANNOUNCE_MS = 1_000;

export function CompletionRoot({ state }: { state: CompletionState }) {
  const key = `${state.doneStage}:${state.viewUrl ?? ""}`;
  const [stored, setStored] = useState({
    key,
    copied: false,
    busy: false,
    error: null as string | null,
  });
  const { copied, busy, error } =
    stored.key === key ? stored : { copied: false, busy: false, error: null };
  const root = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const card = root.current?.querySelector(".record-pill-scope > div:last-child");
    if (!card) return;
    const resize = () => {
      const rect = card.getBoundingClientRect();
      void bridge()
        .request("overlayLayout", { width: rect.width, height: rect.height })
        .catch(() => {});
    };
    const observer = new ResizeObserver(resize);
    observer.observe(card);
    resize();
    return () => observer.disconnect();
  }, []);

  // One actions instance per completion state, like the source's
  // completionActionsRef: it owns the busy guard and the set of actions that
  // already succeeded, so a retried close never repeats a finished copy/open.
  const actions = useMemo(
    () =>
      createCompletionCardActions({
        copy: async () => {
          await bridge().request("completion", { action: "copy" });
        },
        open: async () => {
          await bridge().request("completion", { action: "open" });
        },
        dismiss: async (dismissedAction) => {
          if (dismissedAction === "copy") {
            setStored((previous) =>
              previous.key === key ? { ...previous, copied: true } : previous,
            );
            await new Promise((resolve) => globalThis.setTimeout(resolve, COPY_ANNOUNCE_MS));
          }
          await bridge().request("completion", { action: "dismiss" });
        },
      }),
    [key],
  );

  const action = async (name: CompletionCardAction) => {
    if (busy) return;
    setStored((previous) =>
      previous.key === key ? { ...previous, busy: true, error: null } : previous,
    );
    const result = await actions(name);
    if (result.status === "busy") {
      setStored((previous) => (previous.key === key ? { ...previous, busy: false } : previous));
      return;
    }
    if (result.status === "failed") {
      setStored((previous) =>
        previous.key === key
          ? {
              ...previous,
              busy: false,
              error: completionActionFailureMessage(result, name),
            }
          : previous,
      );
      return;
    }
    setStored((previous) => (previous.key === key ? { ...previous, busy: false } : previous));
  };

  return (
    <div ref={root}>
      <CompletionCard
        stage={state.doneStage ?? "finishing"}
        durationMs={state.durationMs ?? 0}
        savedLocally={state.savedLocally ?? false}
        uploadProgress={state.uploadProgress}
        viewUrl={state.viewUrl ?? null}
        copied={copied}
        busy={busy}
        error={error}
        onAction={(name) => void action(name)}
      />
    </div>
  );
}
