import { AppIconBadge, type ShellAppEntry } from "@agent-native/shell";
import { T } from "gt-react";
import { ArrowUpDownIcon, BookmarkIcon } from "lucide-react";

import { cn } from "../../lib/utils";
import type { StarterModPreviewKind } from "./starterCatalog";

function makeBadgeEntry(catalogId: string, icon: string, displayName: string): ShellAppEntry {
  return {
    workspaceId: "beta",
    workspaceName: "Labs",
    appId: catalogId,
    catalogId,
    displayName,
    icon,
    source: "workspace-app",
    capabilities: ["preview"],
    profileId: `preview-${catalogId}`,
    url: `https://labs.agent-native.com/${catalogId}`,
  };
}

/**
 * Miniature product UI previews rendered inside Starter Mod cards.
 * Uses semantic theme tokens and T3 typography scale so previews match every theme cleanly.
 */
export function ModPreviewArt({
  kind,
  appCatalogId,
  appIcon,
  appName,
  className,
}: {
  readonly kind: StarterModPreviewKind;
  readonly appCatalogId: string;
  readonly appIcon: string;
  readonly appName: string;
  readonly className?: string;
}) {
  const badgeEntry = makeBadgeEntry(appCatalogId, appIcon, appName);

  return (
    <div
      aria-hidden="true"
      className={cn(
        "relative h-32 w-full overflow-hidden border-b border-border/70 bg-muted/35 p-3 select-none",
        className,
      )}
    >
      <div className="h-full w-full">
        {kind === "mail-priority-inbox" ? (
          <MailPriorityPreview />
        ) : kind === "mail-split-pane" ? (
          <MailSplitPanePreview />
        ) : kind === "calendar-focus-blocks" ? (
          <CalendarFocusBlocksPreview />
        ) : kind === "calendar-meeting-briefs" ? (
          <CalendarMeetingBriefsPreview />
        ) : kind === "meetings-to-tasks" ? (
          <MeetingsToTasksPreview />
        ) : kind === "mail-compose-dock" ? (
          <MailComposeDockPreview />
        ) : kind === "brain-clips" ? (
          <div className="flex h-full flex-col justify-center gap-2 rounded-xl border bg-background p-3">
            <div className="flex items-center gap-2 text-xs font-medium">
              <BookmarkIcon className="size-3" />
              <T>Saved clips</T>
            </div>
            <div className="h-1.5 w-3/4 rounded-full bg-muted" />
            <div className="h-1.5 w-1/2 rounded-full bg-muted" />
          </div>
        ) : (
          <SlackPriorityPreview />
        )}
      </div>

      {/* Target app icon anchored cleanly in the bottom-right corner */}
      <div className="pointer-events-none absolute right-2.5 bottom-2.5 rounded-lg bg-card p-0.5 shadow-sm ring-1 ring-border/90">
        <AppIconBadge entry={badgeEntry} size="sm" />
      </div>
    </div>
  );
}

function MailPriorityPreview() {
  return (
    <div className="flex h-full flex-col justify-between rounded-xl border border-border/80 bg-background/95 p-2 shadow-xs">
      <div className="flex items-center justify-between border-b border-border/60 pb-1.5">
        <span className="text-3xs font-medium text-foreground">
          <T>Inbox</T>
        </span>
        <span className="inline-flex items-center gap-1 rounded-full bg-foreground/8 px-1.5 py-0.5 text-4xs font-medium text-foreground">
          <ArrowUpDownIcon className="size-2.5" />
          <T>AI Priority</T>
        </span>
      </div>
      <div className="mt-1.5 flex flex-1 flex-col justify-center gap-1">
        <div className="flex items-center gap-1.5 rounded-md bg-card px-1.5 py-1 ring-1 ring-border/70">
          <span className="size-1.5 shrink-0 rounded-full bg-destructive" />
          <span className="truncate text-3xs font-medium text-foreground">
            <T>Alex · Launch blockers</T>
          </span>
          <span className="ml-auto shrink-0 font-mono text-4xs text-destructive">96</span>
        </div>
        <div className="flex items-center gap-1.5 rounded-md px-1.5 py-0.5">
          <span className="size-1.5 shrink-0 rounded-full bg-warning" />
          <span className="truncate text-3xs text-foreground/85">
            <T>Sarah · Q4 customer note</T>
          </span>
          <span className="ml-auto shrink-0 font-mono text-4xs text-warning-foreground">84</span>
        </div>
        <div className="flex items-center gap-1.5 px-1.5 py-0.5 opacity-50">
          <span className="size-1.5 shrink-0 rounded-full bg-muted-foreground/50" />
          <span className="truncate text-4xs text-muted-foreground">
            <T>Weekly digest (bundled)</T>
          </span>
        </div>
      </div>
    </div>
  );
}

function MailSplitPanePreview() {
  return (
    <div className="grid h-full grid-cols-[44%_1fr] overflow-hidden rounded-xl border border-border/80 bg-background/95 shadow-xs">
      <div className="flex flex-col gap-1 border-r border-border/70 bg-muted/25 p-1.5">
        <div className="truncate rounded-md bg-card px-1.5 py-1 text-4xs font-medium text-foreground ring-1 ring-border/70">
          <T>Alex · Launch…</T>
        </div>
        <div className="truncate px-1.5 py-0.5 text-4xs text-muted-foreground">
          <T>Sarah · Q4 note</T>
        </div>
        <div className="truncate px-1.5 py-0.5 text-4xs text-muted-foreground">
          <T>Design review</T>
        </div>
        <div className="truncate px-1.5 py-0.5 text-4xs text-muted-foreground/75">
          <T>Team sync</T>
        </div>
      </div>
      <div className="flex flex-col gap-1.5 p-2">
        <span className="truncate text-3xs font-semibold text-foreground">
          <T>Launch blockers</T>
        </span>
        <span className="h-1 w-11/12 rounded-full bg-foreground/15" />
        <span className="h-1 w-full rounded-full bg-foreground/12" />
        <span className="h-1 w-3/4 rounded-full bg-foreground/12" />
        <span className="mt-1 h-1 w-1/2 rounded-full bg-foreground/10" />
      </div>
    </div>
  );
}

function CalendarFocusBlocksPreview() {
  return (
    <div className="flex h-full flex-col justify-between rounded-xl border border-border/80 bg-background/95 p-2 shadow-xs">
      <div className="flex items-center justify-between border-b border-border/60 pb-1.5">
        <span className="text-3xs font-medium text-foreground">
          <T>Today</T>
        </span>
        <span className="rounded-full bg-success/15 px-1.5 py-0.5 text-4xs font-medium text-success-foreground">
          <T>2h protected</T>
        </span>
      </div>
      <div className="mt-1.5 grid flex-1 grid-cols-[20px_1fr] items-center gap-x-1.5 gap-y-1">
        <span className="text-right font-mono text-4xs text-muted-foreground">9a</span>
        <div className="flex items-center justify-between rounded-md border border-dashed border-success/55 bg-success/12 px-1.5 py-0.5 text-4xs font-medium text-foreground">
          <span className="truncate">
            <T>Deep Work · Auto</T>
          </span>
        </div>
        <span className="text-right font-mono text-4xs text-muted-foreground">11a</span>
        <div className="truncate rounded-md border border-border/70 bg-card px-1.5 py-0.5 text-4xs text-muted-foreground">
          <T>Product Sync</T>
        </div>
        <span className="text-right font-mono text-4xs text-muted-foreground">1p</span>
        <div className="truncate rounded-md border border-dashed border-success/55 bg-success/12 px-1.5 py-0.5 text-4xs font-medium text-foreground">
          <T>Focus + 15m buffer</T>
        </div>
      </div>
    </div>
  );
}

function CalendarMeetingBriefsPreview() {
  return (
    <div className="flex h-full flex-col justify-between rounded-xl border border-border/80 bg-background/95 p-2 shadow-xs">
      <div className="flex items-center justify-between border-b border-border/60 pb-1.5">
        <span className="truncate text-3xs font-medium text-foreground">
          <T>2:00 PM · Acme Intro</T>
        </span>
        <span className="shrink-0 rounded-full bg-primary/15 px-1.5 py-0.5 text-4xs font-medium text-primary">
          <T>Brief ready</T>
        </span>
      </div>
      <div className="mt-1.5 flex flex-1 flex-col justify-center gap-1 rounded-lg border border-primary/30 bg-primary/6 px-2 py-1.5">
        <span className="text-4xs font-semibold text-primary">
          <T>AI Dossier · 3 sources</T>
        </span>
        <span className="truncate text-4xs text-foreground/90">
          <T>• Last email: SSO timeline</T>
        </span>
        <span className="truncate text-4xs text-foreground/85">
          <T>• Open task: send deck</T>
        </span>
      </div>
    </div>
  );
}

function MeetingsToTasksPreview() {
  return (
    <div className="flex h-full flex-col justify-between rounded-xl border border-border/80 bg-background/95 p-2 shadow-xs">
      <div className="flex items-center justify-between border-b border-border/60 pb-1.5">
        <span className="text-3xs font-medium text-foreground">
          <T>Design Review</T>
        </span>
        <span className="rounded-full bg-primary/15 px-1.5 py-0.5 text-4xs font-medium text-primary">
          <T>2 tasks</T>
        </span>
      </div>
      <div className="mt-1.5 flex flex-1 flex-col justify-center gap-1.5">
        <div className="flex items-center gap-1.5 rounded-md bg-card px-1.5 py-1 ring-1 ring-border/70">
          <span className="size-2 shrink-0 rounded-xs border border-foreground/40" />
          <span className="truncate text-4xs font-medium text-foreground">
            <T>Ship split-pane mod</T>
          </span>
          <span className="ml-auto shrink-0 rounded bg-muted px-1 py-0.5 text-4xs text-muted-foreground">
            <T>You</T>
          </span>
        </div>
        <div className="flex items-center gap-1.5 rounded-md bg-card px-1.5 py-1 ring-1 ring-border/70">
          <span className="size-2 shrink-0 rounded-xs border border-foreground/40" />
          <span className="truncate text-4xs text-foreground/85">
            <T>Share onboarding deck</T>
          </span>
          <span className="ml-auto shrink-0 rounded bg-muted px-1 py-0.5 text-4xs text-muted-foreground">
            <T>Fri</T>
          </span>
        </div>
      </div>
    </div>
  );
}

function SlackPriorityPreview() {
  return (
    <div className="flex h-full flex-col justify-between rounded-xl border border-border/80 bg-background/95 p-2 shadow-xs">
      <div className="flex items-center justify-between border-b border-border/60 pb-1.5">
        <span className="text-3xs font-medium text-foreground">
          <T>Priority</T>
        </span>
        <span className="text-4xs text-muted-foreground">
          <T>3 unread</T>
        </span>
      </div>
      <div className="mt-1.5 flex flex-1 flex-col justify-center gap-1">
        <div className="flex items-center gap-1.5 rounded-md bg-card px-1.5 py-1 ring-1 ring-border/70">
          <span className="rounded bg-primary/15 px-1 py-0.5 text-4xs font-medium text-primary">
            <T>Reply</T>
          </span>
          <span className="truncate text-3xs font-medium text-foreground">
            <T>#launch · Ship today?</T>
          </span>
        </div>
        <div className="flex items-center gap-1.5 px-1.5 py-0.5">
          <span className="rounded bg-success/15 px-1 py-0.5 text-4xs font-medium text-success-foreground">
            <T>DM</T>
          </span>
          <span className="truncate text-3xs text-foreground/85">
            <T>Alice · Mods spec ready</T>
          </span>
        </div>
        <div className="flex items-center gap-1.5 px-1.5 py-0.5 opacity-50">
          <span className="truncate text-4xs text-muted-foreground">
            <T>#random · Team photos</T>
          </span>
        </div>
      </div>
    </div>
  );
}

function MailComposeDockPreview() {
  return (
    <div className="relative h-full rounded-xl border border-border/80 bg-background/90 p-2.5 shadow-xs">
      <div className="space-y-1.5 opacity-45">
        <div className="flex items-center justify-between text-3xs text-foreground">
          <span className="font-medium">
            <T>Design review</T>
          </span>
          <span className="text-4xs text-muted-foreground">2m</span>
        </div>
        <div className="flex items-center justify-between text-3xs text-muted-foreground">
          <span>
            <T>Onboarding copy pass</T>
          </span>
          <span className="text-4xs">14m</span>
        </div>
        <div className="flex items-center justify-between text-3xs text-muted-foreground">
          <span>
            <T>API keys check</T>
          </span>
          <span className="text-4xs">1h</span>
        </div>
      </div>
      <div className="absolute right-8 bottom-0 flex w-36 flex-col gap-1 rounded-t-lg border border-b-0 border-border bg-card px-2 py-1.5 shadow-md">
        <div className="flex items-center justify-between border-b border-border/60 pb-1">
          <span className="text-3xs font-medium text-foreground">
            <T>New Message</T>
          </span>
          <span className="text-4xs text-muted-foreground">×</span>
        </div>
        <span className="truncate text-4xs text-muted-foreground">
          <T>To: team@example.com</T>
        </span>
        <div className="mt-1 flex items-center justify-between">
          <span className="text-4xs text-foreground/80">
            <T>Looks good…</T>
          </span>
          <span className="rounded bg-foreground px-1.5 py-0.5 text-4xs font-medium text-background">
            <T>Send</T>
          </span>
        </div>
      </div>
    </div>
  );
}
