import type { ProactiveCard, ProactiveCardAction, ProactiveCardKind } from "@t3tools/contracts";
import {
  IconAppWindow,
  IconArrowUpRight,
  IconBrandSlack,
  IconCalendar,
  IconCircleCheck,
  IconMail,
  IconNote,
  IconSquareRoundedCheck,
  type Icon,
} from "@tabler/icons-react";
import { useGT } from "gt-react";
import type { ReactNode } from "react";

import { cn } from "../../lib/utils";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";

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
}: {
  readonly card: ProactiveCard;
  /** The app's name when it is in this build's catalog; null hides the open button. */
  readonly appName: string | null;
  readonly onOpenApp?: (() => void) | undefined;
  readonly onAction?: ((action: ProactiveCardAction) => void) | undefined;
  readonly connectionAction?: ((label: string) => (() => void) | undefined) | undefined;
  /** Live link state for a service row, which outranks what the agent wrote when it shared the card. */
  readonly isConnected?: ((label: string) => boolean) | undefined;
  readonly className?: string;
  readonly metadata?: ReactNode;
  readonly inlinePreview?: ReactNode;
}) {
  const gt = useGT();
  const Glyph = KIND_ICONS[card.kind];
  const showOpen = card.app !== undefined && appName !== null && onOpenApp !== undefined;
  const actions = onAction === undefined ? [] : (card.actions ?? []);
  return (
    <section
      aria-label={card.title}
      data-testid="proactive-card"
      className={cn(
        "min-w-0 max-w-xl rounded-xl border border-border bg-card p-3.5 text-card-foreground",
        className,
      )}
    >
      {metadata}
      <div className="flex items-start justify-between gap-2">
        <h3 className="min-w-0 text-sm leading-5 font-semibold text-pretty">{card.title}</h3>
        {card.urgency === "time_sensitive" ? (
          <Badge variant="warning" size="sm" className="shrink-0">
            {gt("Time-sensitive")}
          </Badge>
        ) : card.kind !== "note" ? (
          <Glyph aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
        ) : null}
      </div>
      {card.summary.length > 0 ? (
        <p className="mt-1 text-sm leading-5 text-pretty text-muted-foreground">{card.summary}</p>
      ) : null}
      {card.reason !== undefined ? (
        <p className="mt-1 text-xs leading-4 text-muted-foreground">{card.reason}</p>
      ) : null}
      {card.details !== undefined && card.details.length > 0 ? (
        <dl className="mt-3 grid grid-cols-[fit-content(35%)_minmax(0,1fr)] gap-x-4 gap-y-2 border-t border-border pt-3 text-sm leading-5">
          {card.details.map((detail) => {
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
      {showOpen || actions.length > 0 ? (
        <div className="mt-3 flex flex-wrap gap-1.5">
          {showOpen ? (
            <Button
              size="sm-multiline"
              variant="secondary"
              onClick={onOpenApp}
              className="max-w-full"
            >
              {gt("Open {app}", { app: appName })}
              <IconArrowUpRight aria-hidden="true" />
            </Button>
          ) : null}
          {actions.map((action) => (
            <Button
              key={action.label}
              size="sm-multiline"
              variant="outline"
              onClick={() => onAction?.(action)}
              className="max-w-full"
            >
              <span className="wrap-anywhere">{action.label}</span>
            </Button>
          ))}
        </div>
      ) : null}
    </section>
  );
}
