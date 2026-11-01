import { ArrowUpRight } from "lucide-react";

import { AppIcon } from "./AppIcon";

import { shellAppKey, type ShellAppEntry } from "./appProfile";

export interface AppsLauncherProps {
  readonly entries: ReadonlyArray<ShellAppEntry>;
  readonly onOpen: (entry: ShellAppEntry) => void;
  readonly className?: string;
}

export function AppsLauncher({ entries, onOpen, className }: AppsLauncherProps) {
  if (entries.length === 0) return null;
  return (
    <div
      className={["grid w-full grid-cols-2 gap-2 sm:grid-cols-3", className]
        .filter(Boolean)
        .join(" ")}
      data-slot="apps-launcher"
    >
      {entries.map((entry) => (
        <button
          key={shellAppKey(entry)}
          type="button"
          data-app-id={entry.catalogId ?? entry.appId}
          data-workspace-id={entry.workspaceId}
          onClick={() => onOpen(entry)}
          className="group flex min-w-0 cursor-pointer flex-col gap-1.5 rounded-xl border border-border/70 bg-background/60 p-3 text-left transition-colors hover:border-border hover:bg-accent/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
        >
          <span className="flex items-center gap-2">
            <span className="flex size-7 shrink-0 items-center justify-center rounded-lg border border-border/70 text-xs font-semibold text-muted-foreground uppercase">
              <AppIcon entry={entry} />
            </span>
            <span className="min-w-0 flex-1 truncate text-sm font-medium text-foreground">
              {entry.displayName}
            </span>
            {entry.source !== "crm-beta" ? (
              <ArrowUpRight
                aria-hidden="true"
                className="size-3.5 shrink-0 text-muted-foreground opacity-0 transition-opacity group-hover:opacity-100"
              />
            ) : null}
          </span>
        </button>
      ))}
    </div>
  );
}
