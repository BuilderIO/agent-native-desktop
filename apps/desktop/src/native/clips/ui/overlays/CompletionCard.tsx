import {
  IconAlertTriangle,
  IconCheck,
  IconCopy,
  IconHistory,
  IconLink,
  IconLoader2,
  IconX,
} from "@tabler/icons-react";
import type { ReactNode } from "react";
import { completionCardState, type PillDoneStage } from "../lib/pill-completion.ts";

export interface CompletionCardProps {
  stage: PillDoneStage;
  durationMs: number;
  viewUrl?: string | null;
  savedLocally: boolean;
  uploadProgress?: number | undefined;
  copied?: boolean;
  busy?: boolean;
  error?: string | null;
  reducedMotion?: boolean;
  lookbackText?: string | null;
  lookbackEditable?: boolean;
  lookbackEditLabel?: string;
  onEditLookback?: () => void;
  lookbackEditDialog?: ReactNode;
  onAction: (action: "dismiss" | "copy" | "open", url?: string) => void;
}
function formatDurationCopy(ms: number): string {
  const total = Math.max(0, Math.round(ms / 1000));
  if (total < 60) return `${total} sec`;
  return `${Math.round(total / 60)} min`;
}
export function CompletionCard({
  stage,
  durationMs: doneDurationMs,
  viewUrl,
  savedLocally,
  uploadProgress,
  copied = false,
  busy: completionActionBusy = false,
  error: completionActionError,
  reducedMotion = false,
  lookbackText,
  lookbackEditable = false,
  lookbackEditLabel = "Edit",
  onEditLookback,
  lookbackEditDialog,
  onAction,
}: CompletionCardProps) {
  const runCompletionAction = onAction;
  const card = completionCardState(stage, { hasLink: Boolean(viewUrl), savedLocally });
  const cardBadgeClass =
    card.tone === "ok"
      ? "bg-[var(--pill-card-badge-bg)] text-[var(--pill-card-badge)]"
      : card.tone === "warn"
        ? "bg-[var(--pill-card-badge-warn-bg)] text-[var(--pill-card-badge-warn)]"
        : "bg-[var(--pill-card-well)] text-[var(--pill-card-ink-2)]";
  return (
    <div data-tw-surface className="record-pill-scope flex h-screen w-screen select-none items-end">
      <div aria-live="polite" className="sr-only">
        {card.title}
      </div>
      <div
        className={`w-[340px] flex-none rounded-[14px] border-[0.5px] border-[var(--pill-card-border)] bg-[var(--pill-card-surface)] p-4 ${reducedMotion ? "" : "record-pill-card-in"}`}
      >
        <div className="mb-3 flex items-center gap-2.5">
          <span
            className={`flex size-8 flex-none items-center justify-center rounded-full ${cardBadgeClass}`}
          >
            {card.tone === "ok" ? (
              <IconCheck size={16} stroke={2.4} aria-hidden />
            ) : card.tone === "warn" ? (
              <IconAlertTriangle size={16} stroke={2.2} aria-hidden />
            ) : (
              <IconLoader2
                size={16}
                stroke={2.2}
                aria-hidden
                className={reducedMotion ? "" : "animate-spin"}
              />
            )}
          </span>
          <div className="min-w-0">
            <div className="text-sm font-semibold text-[var(--pill-card-ink)]">{card.title}</div>
            <div className="text-xs text-[var(--pill-card-ink-2)]">
              {formatDurationCopy(doneDurationMs)}
              {stage === "uploading" && uploadProgress !== undefined
                ? ` · ${new Intl.NumberFormat(undefined, { style: "percent" }).format(uploadProgress)}`
                : ""}
              {card.detail ? ` · ${card.detail}` : ""}
            </div>
          </div>
          <button
            type="button"
            onClick={() => void runCompletionAction("dismiss")}
            disabled={completionActionBusy}
            aria-label="Dismiss"
            className="ml-auto flex size-6 flex-none items-center justify-center rounded text-[var(--pill-card-ink-3)] hover:text-[var(--pill-card-ink)]"
          >
            <IconX size={15} aria-hidden />
          </button>
        </div>
        {lookbackText ? (
          <div className="mb-3 flex items-center gap-2 rounded-lg bg-[var(--pill-card-well)] px-2.5 py-2 text-xs text-[var(--pill-card-ink-2)]">
            <IconHistory size={14} className="flex-none" aria-hidden />
            <span className="min-w-0 flex-1 truncate">{lookbackText}</span>
            {lookbackEditable ? (
              <button
                type="button"
                onClick={() => onEditLookback?.()}
                disabled={completionActionBusy}
                className="flex-none font-semibold text-[var(--pill-card-ink)]"
              >
                {lookbackEditLabel}
              </button>
            ) : null}
          </div>
        ) : null}
        {viewUrl ? (
          <div className="mb-3 flex items-center gap-2 rounded-lg bg-[var(--pill-card-well)] px-2.5 py-2 text-xs">
            <IconLink size={14} className="flex-none text-[var(--pill-card-ink-2)]" aria-hidden />
            <button
              type="button"
              aria-label="Copy link"
              disabled={completionActionBusy}
              onClick={() => void runCompletionAction("copy", viewUrl)}
              className="record-pill-mono min-w-0 flex-1 truncate text-start text-[var(--pill-card-ink-2)]"
            >
              {viewUrl.replace(/^https?:\/\//, "")}
            </button>
            <button
              type="button"
              onClick={() => void runCompletionAction("copy", viewUrl)}
              disabled={completionActionBusy}
              aria-label="Copy link"
              className={`flex size-5 flex-none items-center justify-center rounded ${copied ? "text-[var(--pill-card-badge)]" : "text-[var(--pill-card-ink-2)] hover:text-[var(--pill-card-ink)]"}`}
            >
              {copied ? <IconCheck size={14} aria-hidden /> : <IconCopy size={14} aria-hidden />}
            </button>
          </div>
        ) : null}
        <div className="flex gap-2">
          {viewUrl ? (
            <>
              <button
                type="button"
                onClick={() => void runCompletionAction("open", viewUrl)}
                disabled={completionActionBusy}
                className="h-[34px] flex-1 rounded-lg bg-[var(--pill-card-ink)] text-[13px] font-semibold text-[var(--pill-on-chrome)]"
              >
                Open
              </button>
              <button
                type="button"
                onClick={() => void runCompletionAction("copy", viewUrl)}
                disabled={completionActionBusy}
                className="inline-flex h-[34px] flex-1 items-center justify-center gap-1.5 rounded-lg border border-[var(--pill-card-border-strong)] bg-[var(--pill-on-chrome)] text-[13px] font-semibold text-[var(--pill-card-ink)]"
              >
                {copied ? (
                  <>
                    Copied
                    <IconCheck size={14} aria-hidden />
                  </>
                ) : (
                  "Copy"
                )}
              </button>
            </>
          ) : null}
        </div>
        {completionActionError ? (
          <p role="alert" className="mt-2 text-xs text-[var(--pill-card-ink)]">
            {completionActionError}
          </p>
        ) : null}
        {lookbackEditDialog}
      </div>
    </div>
  );
}
