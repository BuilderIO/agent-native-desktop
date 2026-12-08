import { AppIconBadge, type ShellAppEntry } from "@agent-native/shell";
import { T } from "gt-react";
import { ListTreeIcon } from "lucide-react";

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
  appCatalogId,
  appIcon,
  appName,
  className,
}: {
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
      {appCatalogId === "mail-2" ? (
        <div className="grid h-full grid-cols-3 gap-2 rounded-xl border bg-background p-3">
          {["action", "waiting", "reading"].map((lane) => (
            <div key={lane} className="flex min-w-0 flex-col gap-2 rounded-md bg-muted p-2">
              <div className="h-1.5 w-1/2 rounded-full bg-muted-foreground/40" />
              <div className="space-y-1 rounded-sm border bg-card p-1.5">
                <div className="h-1 w-full rounded-full bg-muted-foreground/25" />
                <div className="h-1 w-2/3 rounded-full bg-muted-foreground/25" />
              </div>
            </div>
          ))}
        </div>
      ) : (
        <div className="flex h-full flex-col justify-center gap-2 rounded-xl border bg-background p-3">
          <div className="flex items-center gap-2 text-xs font-medium">
            <ListTreeIcon className="size-3" />
            <T>Check your outline</T>
          </div>
          <div className="h-1.5 w-3/4 rounded-full bg-muted" />
          <div className="ml-3 h-1.5 w-1/2 rounded-full bg-muted" />
        </div>
      )}

      {/* Target app icon anchored cleanly in the bottom-right corner */}
      <div className="pointer-events-none absolute right-2.5 bottom-2.5 rounded-lg bg-card p-0.5 shadow-sm ring-1 ring-border/90">
        <AppIconBadge entry={badgeEntry} size="sm" />
      </div>
    </div>
  );
}
