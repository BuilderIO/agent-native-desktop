import type { ProactiveCard, ProactiveCardAction, ProactiveCardKind } from "@t3tools/contracts";
import { IconAppWindow, IconCalendar, IconMail, IconNote, type Icon } from "@tabler/icons-react";
import { useGT } from "gt-react";

import { cn } from "../../lib/utils";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";

const KIND_ICONS: Readonly<Record<ProactiveCardKind, Icon>> = {
  note: IconNote,
  calendar_glance: IconCalendar,
  mail_digest: IconMail,
  app_view: IconAppWindow,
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
  className,
}: {
  readonly card: ProactiveCard;
  /** The app's name when it is in this build's catalog; null hides the open button. */
  readonly appName: string | null;
  readonly onOpenApp?: (() => void) | undefined;
  readonly onAction?: ((action: ProactiveCardAction) => void) | undefined;
  readonly className?: string;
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
        "min-w-0 rounded-xl border border-border bg-card p-3.5 text-card-foreground shadow-xs/5",
        className,
      )}
    >
      <div className="flex items-start gap-2.5">
        <Glyph aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
        <div className="min-w-0 flex-1 space-y-1">
          <div className="flex items-start justify-between gap-2">
            <h3 className="min-w-0 text-sm leading-5 font-medium text-pretty">{card.title}</h3>
            {card.urgency === "time_sensitive" ? (
              <Badge variant="warning" size="sm" className="shrink-0">
                {gt("Time-sensitive")}
              </Badge>
            ) : null}
          </div>
          {card.summary.length > 0 ? (
            <p className="text-sm leading-5 text-pretty text-muted-foreground">{card.summary}</p>
          ) : null}
          {card.details !== undefined && card.details.length > 0 ? (
            <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1 pt-1 text-sm">
              {card.details.map((detail) => (
                <div key={`${detail.label}:${detail.value}`} className="contents">
                  <dt className="text-muted-foreground">{detail.label}</dt>
                  <dd className="min-w-0 truncate">{detail.value}</dd>
                </div>
              ))}
            </dl>
          ) : null}
        </div>
      </div>
      {showOpen || actions.length > 0 ? (
        <div className="mt-3 flex flex-wrap gap-1.5 ps-6.5">
          {showOpen ? (
            <Button size="sm" variant="outline" onClick={onOpenApp}>
              {gt("Open {app}", { app: appName })}
            </Button>
          ) : null}
          {actions.map((action) => (
            <Button key={action.label} size="sm" variant="ghost" onClick={() => onAction?.(action)}>
              {action.label}
            </Button>
          ))}
        </div>
      ) : null}
    </section>
  );
}
