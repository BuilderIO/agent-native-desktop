import { AppIconBadge, type ShellAppEntry } from "@agent-native/shell";
import { CheckIcon, StarIcon } from "lucide-react";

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
 * Miniature product UI previews rendered inside Starter Mod cards.
 * Uses semantic theme tokens and T3 typography scale so previews match every theme cleanly.
 */
export function ModPreviewArt({
  modId,
  appCatalogId,
  appIcon,
  appName,
  className,
}: {
  readonly modId?: string;
  readonly appCatalogId: string;
  readonly appIcon: string;
  readonly appName: string;
  readonly className?: string;
}) {
  const badgeEntry = makeBadgeEntry(appCatalogId, appIcon, appName);
  const split = modId === "mail-split-pane";
  const compose = modId === "mail-compose-dock";
  const priority = modId === "mail-priority-inbox" || modId === "slack-priority-feed";
  const followUps = modId === "tasks-meeting-follow-ups";

  return (
    <div
      aria-hidden="true"
      className={cn(
        "relative h-32 w-full overflow-hidden border-b border-border/70 bg-muted/35 p-3 select-none",
        className,
      )}
    >
      <div className="relative flex h-full overflow-hidden rounded-xl border bg-background">
        <div className="flex min-w-0 flex-1 flex-col justify-center gap-1.5 p-2">
          {["first", "second", "third"].map((row) => (
            <div
              key={row}
              className={cn(
                "flex h-5 items-center gap-1.5 rounded-sm px-1.5",
                (priority && row === "first") || (split && row === "second")
                  ? "bg-accent text-accent-foreground"
                  : "text-muted-foreground",
              )}
            >
              {priority && row === "first" ? <StarIcon className="size-2.5" /> : null}
              {followUps ? (
                <span className="grid size-3 place-items-center rounded-sm border">
                  {row === "first" ? <CheckIcon className="size-2.5" /> : null}
                </span>
              ) : null}
              <span className="h-1 w-2/3 rounded-full bg-current opacity-20" />
            </div>
          ))}
        </div>
        {split ? (
          <div className="flex w-3/5 flex-col justify-center gap-2 border-l p-3">
            <span className="h-1.5 w-2/3 rounded-full bg-muted-foreground/30" />
            <span className="h-1 w-full rounded-full bg-muted-foreground/15" />
            <span className="h-1 w-3/4 rounded-full bg-muted-foreground/15" />
          </div>
        ) : null}
        {compose ? (
          <div className="absolute right-2 bottom-0 flex h-3/4 w-3/5 flex-col gap-2 rounded-t-md border bg-card p-2 shadow-sm">
            <span className="h-1.5 w-1/2 rounded-full bg-muted-foreground/30" />
            <span className="h-1 w-full rounded-full bg-muted-foreground/15" />
            <span className="mt-auto h-2 w-6 rounded-sm bg-primary/50" />
          </div>
        ) : null}
      </div>

      {/* Target app icon anchored cleanly in the bottom-right corner */}
      <div className="pointer-events-none absolute right-2.5 bottom-2.5 rounded-lg bg-card p-0.5 shadow-sm ring-1 ring-border/90">
        <AppIconBadge entry={badgeEntry} size="sm" />
      </div>
    </div>
  );
}
