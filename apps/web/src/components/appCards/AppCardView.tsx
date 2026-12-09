import { appCardPayloadText, slackCardAvatarUrl } from "@t3tools/client-runtime/app-card-feed";
import type { AppCardSpec } from "@t3tools/contracts";
import {
  IconArrowUpRight,
  IconBrandSlack,
  IconCalendarEvent,
  IconCheck,
  IconMail,
  IconRobot,
  IconSquareRoundedCheck,
  IconMessageQuestion,
} from "@tabler/icons-react";
import { useGT } from "gt-react";
import { useState, type ReactNode } from "react";

import { Button } from "../ui/button";
import { Textarea } from "../ui/textarea";
import { InlineAppPreview } from "./InlineAppPreview";
import { QuestionsAppCard } from "./QuestionsAppCard";

const APP_ICONS = {
  mail_reply: IconMail,
  slack_reply: IconBrandSlack,
  meeting_prep: IconCalendarEvent,
  task_diff: IconSquareRoundedCheck,
  automation_suggestion: IconRobot,
  questions: IconMessageQuestion,
} as const;

export function AppCardView({
  card,
  selected = false,
  editable = false,
  onDraftChange,
  onPrimaryAction,
  onExpand,
  onQuestionAnswer,
  inlinePreview,
  hasLead = false,
}: {
  readonly card: AppCardSpec;
  readonly selected?: boolean;
  readonly editable?: boolean;
  readonly onDraftChange?: ((value: string) => void) | undefined;
  readonly onPrimaryAction?: (() => void) | undefined;
  readonly onExpand?: (() => void) | undefined;
  readonly onQuestionAnswer?: ((value: string, note: string) => void) | undefined;
  readonly inlinePreview?: ReactNode | undefined;
  /** The agent's own message already introduces the card. */
  readonly hasLead?: boolean | undefined;
}) {
  const gt = useGT();
  const Icon = APP_ICONS[card.cardKind];
  const [draft, setDraft] = useState(() => appCardPayloadText(card, "draft"));
  const preview =
    inlinePreview ??
    (!window.desktopBridge && card.embedCardUrl ? (
      <InlineAppPreview title={card.title} src={card.embedCardUrl} />
    ) : null);
  // The embedded app shows its own draft, so the card adds no copy of it and no box around it.
  const liveApp =
    preview !== null &&
    card.cardKind !== "questions" &&
    (card.cardKind === "slack_reply" || card.embedCardUrl !== undefined);
  const avatarUrl = slackCardAvatarUrl(card);
  const completed = card.status === "done" || card.status === "applied";
  const primaryActionLabel = card.primaryAction.label.trim();
  const primaryActionDuplicatesOpen = /^(?:open|review)\b/i.test(primaryActionLabel);
  const updateDraft = (value: string) => {
    setDraft(value);
    onDraftChange?.(value);
  };
  const doneLabel = completed ? (
    <div className="flex items-center gap-2 text-sm text-muted-foreground">
      <IconCheck aria-hidden="true" className="size-4" />
      {card.status === "done" ? gt("Done") : gt("Applied")}
    </div>
  ) : null;
  if (liveApp) {
    return (
      <article aria-label={card.title} data-testid="app-card" className="min-w-0 space-y-2">
        {hasLead ? null : (
          <p className="text-sm leading-relaxed text-pretty">{card.subtitle || card.title}</p>
        )}
        {preview}
        {doneLabel ?? (
          <div className="flex flex-wrap gap-1.5">
            {onExpand === undefined ? null : (
              <Button size="sm-pill" variant="secondary" onClick={onExpand}>
                {gt("Open {app}", { app: card.app })}
                <IconArrowUpRight aria-hidden="true" />
              </Button>
            )}
            {onPrimaryAction === undefined ||
            (onExpand !== undefined && primaryActionDuplicatesOpen) ? null : (
              <Button size="sm-pill" variant="secondary" onClick={onPrimaryAction}>
                {card.primaryAction.label}
              </Button>
            )}
          </div>
        )}
      </article>
    );
  }
  return (
    <article
      aria-label={card.title}
      data-testid="app-card"
      className={`min-w-0 overflow-hidden rounded-2xl border bg-card p-5 text-card-foreground ${selected ? "border-primary/40 shadow-sm" : "border-border"}`}
    >
      <div className="flex items-start gap-3">
        <span className="grid size-9 shrink-0 place-items-center rounded-xl bg-secondary text-secondary-foreground">
          {avatarUrl ? (
            <img alt="" src={avatarUrl} className="size-full rounded-xl object-cover" />
          ) : (
            <Icon aria-hidden="true" className="size-[18px]" />
          )}
        </span>
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2 text-xs text-muted-foreground">
            <span>{card.app}</span>
            {card.status === "snoozed" ? (
              <span className="rounded-full bg-secondary px-2 py-0.5 text-secondary-foreground">
                {gt("Snoozed")}
              </span>
            ) : null}
          </div>
          <h2
            className={`mt-1 text-base font-semibold leading-6 ${completed ? "line-through opacity-60" : ""}`}
          >
            {card.title}
          </h2>
          <p className="mt-1 text-sm text-muted-foreground">{card.subtitle}</p>
        </div>
        <IconRobot aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
      </div>
      {card.cardKind === "questions" ? null : (
        <div className="mt-5 rounded-xl bg-muted/50 p-4">
          <p className="text-sm leading-6 text-muted-foreground">
            {appCardPayloadText(card, "context")}
          </p>
          {(editable || card.cardKind === "slack_reply") && !completed ? (
            <Textarea
              aria-label={gt("Draft")}
              value={draft}
              onChange={(event) => updateDraft(event.target.value)}
              rows={4}
              className="mt-3"
            />
          ) : (
            <p className="mt-3 whitespace-pre-wrap text-sm leading-6">{draft}</p>
          )}
        </div>
      )}
      {preview ? <div className="mt-4 empty:hidden">{preview}</div> : null}
      {card.cardKind === "questions" && card.questions?.[0] ? (
        <div className="mt-4">
          <QuestionsAppCard
            prompt={card.questions[0].prompt}
            options={card.questions[0].options}
            allowNote={card.questions[0].allowNote}
            disabled={completed}
            onSubmit={(value, note) => onQuestionAnswer?.(value, note)}
          />
        </div>
      ) : null}
      {completed ? (
        <div className="mt-4">{doneLabel}</div>
      ) : (
        <div className="mt-4 flex flex-wrap items-center gap-2">
          {onPrimaryAction === undefined || card.cardKind === "questions" ? null : (
            <Button size="sm" onClick={onPrimaryAction}>
              {card.primaryAction.label}
            </Button>
          )}
          {onExpand === undefined ? null : (
            <Button size="sm" variant="ghost" onClick={onExpand}>
              {gt("Expand")}
              <IconArrowUpRight aria-hidden="true" />
            </Button>
          )}
        </div>
      )}
    </article>
  );
}
