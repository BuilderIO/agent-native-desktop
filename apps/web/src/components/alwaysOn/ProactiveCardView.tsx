import type { ProactiveCard, ProactiveCardAction, ProactiveCardKind } from "@t3tools/contracts";
import {
  IconAppWindow,
  IconArrowUpRight,
  IconBrandSlack,
  IconCalendar,
  IconCircleCheck,
  IconDots,
  IconInfoCircle,
  IconMail,
  IconNote,
  IconSquareRoundedCheck,
  type Icon,
} from "@tabler/icons-react";
import { isWorkflowSuggestion } from "@t3tools/shared/workflowDiscovery";
import { useGT } from "gt-react";
import type { ReactNode } from "react";

import { cn } from "../../lib/utils";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "../ui/menu";
import { Textarea } from "../ui/textarea";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";

const KIND_ICONS: Readonly<Record<ProactiveCardKind, Icon>> = {
  note: IconNote,
  calendar_glance: IconCalendar,
  mail_digest: IconMail,
  task_rollup: IconSquareRoundedCheck,
  app_view: IconAppWindow,
  slack_watch: IconBrandSlack,
};

/**
 * What a bot shared. The card runs nothing itself: an action only sends its prompt into the bot's
 * chat, and the app button only opens the app beside it.
 */
export function ProactiveCardView({
  card,
  appName,
  onOpenApp,
  onAction,
  connectionAction,
  isConnected,
  className,
  metadata,
  inlinePreview,
  chromeless: chromelessProp,
  hasLead = false,
  reason,
  footer,
  actionPending = false,
  onDismiss,
}: {
  readonly card: ProactiveCard;
  /** The app's name when it is in this build's catalog; null hides the open button. */
  readonly appName: string | null;
  readonly onOpenApp?: (() => void) | undefined;
  readonly onAction?: ((action: ProactiveCardAction, index: number) => void) | undefined;
  readonly connectionAction?: ((label: string) => (() => void) | undefined) | undefined;
  /** Live link state for a service row, which outranks what the agent wrote when it shared the card. */
  readonly isConnected?: ((label: string) => boolean) | undefined;
  readonly className?: string;
  readonly metadata?: ReactNode;
  readonly inlinePreview?: ReactNode;
  /** The app speaks for the card, so it drops its box, title and badge. */
  readonly chromeless?: boolean | undefined;
  /** The agent's own message already introduces the card. */
  readonly hasLead?: boolean | undefined;
  readonly reason?: string | undefined;
  readonly footer?: ReactNode;
  readonly actionPending?: boolean;
  readonly onDismiss?: (() => void) | undefined;
}) {
  const gt = useGT();
  const workflow = isWorkflowSuggestion(card.dedupeKey);
  const chromeless = chromelessProp ?? inlinePreview !== undefined;
  const Glyph = KIND_ICONS[card.kind];
  const showOpen = card.app !== undefined && appName !== null && onOpenApp !== undefined;
  const appLabel = appName?.toLowerCase();
  const actions = (onAction === undefined ? [] : (card.actions ?? []))
    .map((action, actionIndex) => ({ action, actionIndex }))
    .filter(({ action }) => {
      if (!chromeless || !showOpen) return true;
      const label = action.label.trim().toLowerCase();
      const prompt = action.prompt.trim().toLowerCase().replace(/[.!]$/, "");
      return (
        prompt !== label ||
        !["open", "review", "open " + appLabel, "review " + appLabel].includes(label)
      );
    });
  return (
    <section
      aria-label={card.title}
      data-testid="proactive-card"
      className={cn(
        "min-w-0",
        !chromeless &&
          "max-w-xl overflow-hidden rounded-xl border border-border bg-card p-3.5 text-card-foreground",
        className,
      )}
    >
      {metadata}
      {chromeless ? (
        hasLead ? null : (
          <p className="mb-2 text-sm leading-relaxed text-pretty">{card.summary || card.title}</p>
        )
      ) : (
        <>
          <div className="flex items-start justify-between gap-2">
            <h3 className="min-w-0 text-sm leading-5 font-semibold text-pretty">{card.title}</h3>
            {reason ? (
              <Tooltip>
                <TooltipTrigger
                  render={<Button size="icon-sm" variant="ghost-muted" />}
                  aria-label={gt("Why this was surfaced")}
                  className="-mt-1 -mr-1"
                >
                  <IconInfoCircle aria-hidden="true" className="size-4" />
                </TooltipTrigger>
                <TooltipPopup>{gt("Surfaced because: {reason}", { reason })}</TooltipPopup>
              </Tooltip>
            ) : null}
            {card.urgency === "time_sensitive" ? (
              <Badge variant="warning" size="sm" className="shrink-0">
                {gt("Time-sensitive")}
              </Badge>
            ) : card.kind !== "note" ? (
              <Glyph aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
            ) : null}
          </div>
          {card.summary.length > 0 ? (
            <p className="mt-1 text-sm leading-5 text-pretty text-muted-foreground">
              {card.summary}
            </p>
          ) : null}
          {card.reason !== undefined ? (
            <p className="mt-1 text-xs leading-4 text-muted-foreground">{card.reason}</p>
          ) : null}
        </>
      )}
      {card.details !== undefined && card.details.length > 0 ? (
        <dl
          className={cn(
            "grid grid-cols-[fit-content(35%)_minmax(0,1fr)] gap-x-4 gap-y-2 text-sm leading-5",
            chromeless ? "mb-2" : "mt-3 border-t border-border pt-3",
          )}
        >
          {card.details.map((detail) => {
            if (
              inlinePreview &&
              card.kind === "slack_watch" &&
              detail.label.toLowerCase() === "draft reply"
            )
              return null;
            const connected = isConnected?.(detail.label) === true;
            const connect = connected ? undefined : connectionAction?.(detail.label);
            return (
              <div key={`${detail.label}:${detail.value}`} className="contents">
                <dt className="font-medium wrap-anywhere">{detail.label}</dt>
                <dd className="flex min-w-0 items-center justify-between gap-2 text-muted-foreground">
                  {connected ? (
                    <span className="inline-flex items-center gap-1.5 text-foreground">
                      <IconCircleCheck aria-hidden="true" className="size-4 text-success" />
                      {gt("Connected")}
                    </span>
                  ) : card.kind === "slack_watch" &&
                    detail.label.toLowerCase() === "draft reply" ? (
                    <Textarea aria-label={gt("Draft")} defaultValue={detail.value} rows={3} />
                  ) : (
                    <span className="wrap-anywhere">{detail.value}</span>
                  )}
                  {connect === undefined ? null : (
                    <Button
                      size="xs"
                      variant="outline"
                      onClick={connect}
                      aria-label={gt("Connect {app}", { app: detail.label })}
                    >
                      {gt("Connect")}
                    </Button>
                  )}
                </dd>
              </div>
            );
          })}
        </dl>
      ) : null}
      {inlinePreview}
      {showOpen || actions.length > 0 || onDismiss ? (
        <div className={cn("flex flex-wrap gap-1.5", chromeless ? "mt-2" : "mt-3")}>
          {showOpen ? (
            <Button
              size={chromeless ? "sm-pill" : "sm-multiline"}
              variant="secondary"
              onClick={onOpenApp}
              className="max-w-full"
            >
              {gt("Open {app}", { app: appName })}
              <IconArrowUpRight aria-hidden="true" />
            </Button>
          ) : null}
          {actions.slice(0, 2).map(({ action, actionIndex }, index) => (
            <Button
              key={action.label}
              size={chromeless ? "sm-pill" : "sm-multiline"}
              variant={chromeless || index === 0 ? "secondary" : "ghost-muted"}
              disabled={actionPending}
              onClick={() => onAction?.(action, actionIndex)}
              className="max-w-full"
            >
              <span className={chromeless ? "truncate" : "wrap-anywhere"}>
                {workflow
                  ? action.label === "Create Filter"
                    ? gt("Create Filter")
                    : gt("Turn into Routine")
                  : action.label}
              </span>
            </Button>
          ))}
          {onDismiss ? (
            <Button
              size={chromeless ? "sm-pill" : "sm-multiline"}
              variant="ghost-muted"
              disabled={actionPending}
              onClick={onDismiss}
              aria-label={gt("Dismiss card")}
            >
              {workflow ? gt("Dismiss card") : gt("Dismiss")}
            </Button>
          ) : null}
          {actions.length > 2 ? (
            <DropdownMenu>
              <DropdownMenuTrigger
                render={
                  <Button size={chromeless ? "icon-sm-pill" : "icon-sm"} variant="ghost-muted" />
                }
                aria-label={gt("More actions")}
                className="ml-auto shrink-0"
                disabled={actionPending}
              >
                <IconDots aria-hidden="true" />
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                {actions.slice(2).map(({ action, actionIndex }) => (
                  <DropdownMenuItem
                    key={action.label}
                    onClick={() => onAction?.(action, actionIndex)}
                  >
                    {action.label}
                  </DropdownMenuItem>
                ))}
              </DropdownMenuContent>
            </DropdownMenu>
          ) : null}
        </div>
      ) : null}
      {footer}
    </section>
  );
}
