import { AppIconBadge, type ShellAppEntry } from "@agent-native/shell";
import { T } from "gt-react";
import { ArrowUpDownIcon, BotIcon } from "lucide-react";

import { cn } from "../../lib/utils";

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
 * Miniature product UI previews rendered inside Starter Mod and Code Mod cards.
 * Uses semantic theme tokens and T3 typography scale so previews match every theme cleanly.
 */
export function ModPreviewArt({
  kind,
  appCatalogId,
  appIcon,
  appName,
  className,
}: {
  readonly kind: string;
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
        ) : kind === "slack-priority-feed" ? (
          <SlackPriorityPreview />
        ) : kind === "mail-compose-dock" ? (
          <MailComposeDockPreview />
        ) : (
          <DocsInlineAgentPreview />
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
          <T>Importance</T>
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
            <T>Weekly release digest</T>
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
          <T>To: team@builder.io</T>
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

function DocsInlineAgentPreview() {
  return (
    <div className="grid h-full grid-cols-2 gap-2">
      <div className="flex flex-col justify-between rounded-xl border border-border/80 bg-background/95 p-2 shadow-xs">
        <span className="text-3xs font-semibold text-foreground">
          <T>Launch Memo</T>
        </span>
        <p className="text-4xs leading-snug text-muted-foreground">
          <T>
            Focus first run on{" "}
            <span className="rounded bg-primary/15 px-0.5 text-foreground">starter mods</span> with
            zero wait.
          </T>
        </p>
        <span className="text-4xs text-muted-foreground/75">
          <T>Edited just now</T>
        </span>
      </div>
      <div className="flex flex-col justify-between rounded-xl border border-primary/30 bg-card p-2 shadow-xs">
        <div className="flex items-center gap-1 text-4xs font-medium text-primary">
          <BotIcon className="size-2.5" />
          <T>Agent reply</T>
        </div>
        <p className="text-4xs leading-snug text-foreground/85">
          <T>Added 2 benchmarks from Q4 onboarding.</T>
        </p>
        <span className="w-fit rounded bg-foreground/8 px-1.5 py-0.5 text-4xs font-medium text-foreground">
          <T>Apply edit</T>
        </span>
      </div>
    </div>
  );
}
