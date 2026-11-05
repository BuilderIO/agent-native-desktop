import { LayoutGrid } from "lucide-react";

import { AppIcon } from "./AppIcon";

import { shellAppKey, type ShellAppEntry } from "./appProfile";

export interface AppCatalogProps {
  readonly entries: ReadonlyArray<ShellAppEntry>;
  readonly onOpen: (entry: ShellAppEntry) => void;
  readonly selectedKey?: string | null;
  readonly className?: string;
}

export function AppCatalog({ entries, onOpen, selectedKey, className }: AppCatalogProps) {
  if (entries.length === 0) return null;
  return (
    <div
      className={["flex flex-col gap-px px-2", className].filter(Boolean).join(" ")}
      data-slot="app-catalog"
    >
      <div className="flex items-center gap-1.5 px-2 pt-2 pb-1 text-2xs font-medium tracking-wide text-sidebar-muted-foreground uppercase">
        <LayoutGrid aria-hidden="true" className="size-3" />
        <span>Apps</span>
      </div>
      <ul className="flex flex-col gap-px" role="list">
        {entries.map((entry) => {
          const isSelected = selectedKey === shellAppKey(entry);
          return (
            <li key={shellAppKey(entry)}>
              <button
                type="button"
                data-app-id={entry.catalogId ?? entry.appId}
                data-workspace-id={entry.workspaceId}
                aria-current={isSelected ? "page" : undefined}
                onClick={() => onOpen(entry)}
                className={[
                  "flex w-full cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm text-sidebar-foreground transition-colors hover:bg-sidebar-row-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                  isSelected ? "bg-sidebar-row-active" : null,
                ]
                  .filter(Boolean)
                  .join(" ")}
              >
                <span className="flex size-5 shrink-0 items-center justify-center rounded bg-sidebar-row-hover text-2xs font-semibold text-sidebar-muted-foreground uppercase">
                  <AppIcon entry={entry} />
                </span>
                <span className="min-w-0 flex-1 truncate">{entry.displayName}</span>
              </button>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
