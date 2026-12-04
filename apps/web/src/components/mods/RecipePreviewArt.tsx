import { T } from "gt-react";
import {
  CalendarDaysIcon,
  CheckIcon,
  ListChecksIcon,
  MailIcon,
  MessageSquareIcon,
} from "lucide-react";
import type { ReactNode } from "react";

type RecipeId =
  | "recipe-meeting-notes-to-todos"
  | "recipe-slack-requests-to-todos"
  | "recipe-vip-mail-slack-alerts"
  | "recipe-morning-rollup";

export function RecipePreviewArt({ recipeId }: { readonly recipeId: RecipeId }) {
  return (
    <div
      aria-hidden="true"
      className="relative h-32 w-full overflow-hidden border-b border-border/70 bg-muted/35 p-3 select-none"
    >
      <div className="h-full w-full">
        {recipeId === "recipe-meeting-notes-to-todos" ? <MeetingPreview /> : null}
        {recipeId === "recipe-slack-requests-to-todos" ? <SlackTaskPreview /> : null}
        {recipeId === "recipe-vip-mail-slack-alerts" ? <VipAlertsPreview /> : null}
        {recipeId === "recipe-morning-rollup" ? <MorningRollupPreview /> : null}
      </div>
    </div>
  );
}

function PreviewFrame({ children }: { readonly children: ReactNode }) {
  return (
    <div className="flex h-full flex-col justify-between rounded-xl border border-border/80 bg-background/95 p-2 shadow-xs">
      {children}
    </div>
  );
}

function PreviewTitle({ children }: { readonly children: ReactNode }) {
  return (
    <div className="flex items-center justify-between border-b border-border/60 pb-1.5">
      <span className="text-3xs font-medium text-foreground">{children}</span>
    </div>
  );
}

function MeetingPreview() {
  return (
    <PreviewFrame>
      <PreviewTitle>
        <T>Meeting notes</T>
      </PreviewTitle>
      <div className="mt-1.5 grid flex-1 grid-cols-[1fr_auto_1fr] items-center gap-2">
        <div className="flex min-w-0 flex-col justify-center gap-1.5 rounded-lg border border-border/70 bg-card p-2">
          <span className="flex items-center gap-1 text-4xs font-medium text-foreground">
            <CalendarDaysIcon className="size-3 text-muted-foreground" />
            <T>Design review</T>
          </span>
          <span className="h-1 w-full rounded-full bg-foreground/15" />
          <span className="h-1 w-4/5 rounded-full bg-foreground/10" />
        </div>
        <span className="text-xs text-muted-foreground">→</span>
        <div className="flex min-w-0 flex-col justify-center gap-1 rounded-lg border border-primary/25 bg-primary/5 p-1.5">
          <span className="text-4xs font-medium text-primary">
            <T>Tasks</T>
          </span>
          <span className="flex items-center gap-1 truncate text-4xs text-foreground">
            <span className="size-2 shrink-0 rounded-xs border border-primary/60" />
            <T>Ship the update</T>
          </span>
          <span className="flex items-center gap-1 truncate text-4xs text-muted-foreground">
            <span className="size-2 shrink-0 rounded-xs border border-border" />
            <T>Share notes</T>
          </span>
        </div>
      </div>
    </PreviewFrame>
  );
}

function SlackTaskPreview() {
  return (
    <PreviewFrame>
      <PreviewTitle>
        <T>Slack follow-ups</T>
      </PreviewTitle>
      <div className="mt-1.5 grid flex-1 grid-cols-[1fr_auto_1fr] items-center gap-2">
        <div className="flex min-w-0 flex-col gap-1 rounded-lg border border-border/70 bg-card p-2">
          <span className="flex items-center gap-1 text-4xs font-medium text-foreground">
            <MessageSquareIcon className="size-3 text-primary" />
            <T># project-launch</T>
          </span>
          <span className="truncate text-4xs text-muted-foreground">
            <T>Can you send the latest deck?</T>
          </span>
        </div>
        <span className="text-xs text-muted-foreground">→</span>
        <div className="flex min-w-0 items-start gap-1.5 rounded-lg border border-border/70 bg-card p-2">
          <span className="mt-0.5 size-2 shrink-0 rounded-xs border border-foreground/40" />
          <span className="min-w-0">
            <span className="block text-4xs font-medium text-foreground">
              <T>Send latest deck</T>
            </span>
            <span className="block truncate text-4xs text-muted-foreground">
              <T>↗ Slack message</T>
            </span>
          </span>
        </div>
      </div>
    </PreviewFrame>
  );
}

function VipAlertsPreview() {
  return (
    <PreviewFrame>
      <PreviewTitle>
        <T>Priority alerts</T>
      </PreviewTitle>
      <div className="mt-1.5 flex flex-1 flex-col justify-center gap-1.5">
        <div className="flex items-center gap-2 rounded-lg border border-destructive/20 bg-destructive/5 px-2 py-1.5">
          <MailIcon className="size-3.5 shrink-0 text-destructive" />
          <span className="min-w-0 flex-1">
            <span className="block truncate text-4xs font-medium text-foreground">
              <T>Mail · Jordan Lee</T>
            </span>
            <span className="block truncate text-4xs text-muted-foreground">
              <T>Contract approval needed</T>
            </span>
          </span>
          <span className="shrink-0 rounded-full bg-destructive/10 px-1.5 py-0.5 text-4xs font-medium text-destructive">
            <T>HIGH</T>
          </span>
        </div>
        <div className="flex items-center gap-2 rounded-lg border border-border/70 bg-card px-2 py-1.5">
          <MessageSquareIcon className="size-3.5 shrink-0 text-primary" />
          <span className="min-w-0 flex-1 truncate text-4xs text-foreground">
            <T>Slack · Direct mention from Alex</T>
          </span>
          <span className="size-1.5 shrink-0 rounded-full bg-primary" />
        </div>
      </div>
    </PreviewFrame>
  );
}

function MorningRollupPreview() {
  return (
    <PreviewFrame>
      <PreviewTitle>
        <span className="flex items-center gap-1">
          <ListChecksIcon className="size-3 text-primary" />
          <T>Your morning rollup</T>
        </span>
      </PreviewTitle>
      <div className="mt-1.5 grid flex-1 grid-cols-3 gap-1.5">
        <div className="flex min-w-0 flex-col gap-1 rounded-lg border border-border/70 bg-card p-1.5">
          <span className="flex items-center gap-1 text-4xs font-medium text-foreground">
            <MessageSquareIcon className="size-2.5 text-primary" />
            <T>Slack</T>
          </span>
          <span className="truncate text-4xs text-muted-foreground">
            <T>3 priority messages</T>
          </span>
        </div>
        <div className="flex min-w-0 flex-col gap-1 rounded-lg border border-border/70 bg-card p-1.5">
          <span className="flex items-center gap-1 text-4xs font-medium text-foreground">
            <MailIcon className="size-2.5 text-primary" />
            <T>Mail</T>
          </span>
          <span className="truncate text-4xs text-muted-foreground">
            <T>2 need a reply</T>
          </span>
        </div>
        <div className="flex min-w-0 flex-col gap-1 rounded-lg border border-border/70 bg-card p-1.5">
          <span className="flex items-center gap-1 text-4xs font-medium text-foreground">
            <CheckIcon className="size-2.5 text-success-foreground" />
            <T>Today</T>
          </span>
          <span className="truncate text-4xs text-muted-foreground">
            <T>4 tasks · 2 meetings</T>
          </span>
        </div>
      </div>
    </PreviewFrame>
  );
}
