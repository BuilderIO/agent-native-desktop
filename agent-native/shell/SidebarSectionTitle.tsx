import { IconChevronDown, IconChevronRight } from "@tabler/icons-react";
import type { ReactNode } from "react";

import { ShellIcon } from "./icons";

/** A section header's "+" control; hosts render their own trigger (a button or a menu trigger) with it. */
export const SIDEBAR_SECTION_ADD_TRIGGER_CLASS =
  "flex size-[22px] shrink-0 cursor-pointer items-center justify-center rounded-[7px] text-icon transition-colors hover:bg-hover hover:text-sidebar-foreground focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-brand disabled:cursor-default disabled:opacity-50 data-popup-open:bg-hover";

/**
 * A sidebar section's hairline and title row (Agents, Chats, Apps, Mods): the title, a fold
 * chevron beside it when the section folds, and the section's "+" on the right.
 */
export function SidebarSectionTitle({
  label,
  listId,
  collapsed = false,
  onCollapsedChange,
  action,
  divider = true,
}: {
  readonly label: string;
  /** The hairline above the title; the first section has none. */
  readonly divider?: boolean;
  /** The id of the list the title folds. */
  readonly listId?: string;
  readonly collapsed?: boolean;
  /** Omit for a section that always stays open. */
  readonly onCollapsedChange?: (collapsed: boolean) => void;
  readonly action?: ReactNode;
}) {
  return (
    <>
      {divider ? (
        <div aria-hidden="true" className="mr-4 mb-2 ml-[18px] h-px shrink-0 bg-hairline" />
      ) : null}
      <div
        data-slot="sidebar-section-header"
        className="group/sec flex h-8 shrink-0 items-center gap-1.5 pr-2.5 pl-[18px] text-[11px] font-[550] text-sidebar-muted-foreground"
      >
        {onCollapsedChange ? (
          <button
            type="button"
            aria-expanded={!collapsed}
            aria-controls={listId}
            onClick={() => onCollapsedChange(!collapsed)}
            className="-ml-1 flex h-6 min-w-0 cursor-pointer items-center gap-1 rounded-[5px] px-1 transition-colors hover:text-sidebar-foreground focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-brand"
          >
            <span className="truncate">{label}</span>
            <ShellIcon
              icon={collapsed ? IconChevronRight : IconChevronDown}
              size={12}
              className={[
                "text-faint transition-opacity duration-[120ms]",
                collapsed
                  ? "opacity-100"
                  : "opacity-0 group-hover/sec:opacity-100 group-focus-within/sec:opacity-100",
              ].join(" ")}
            />
          </button>
        ) : (
          <h2 className="min-w-0 truncate">{label}</h2>
        )}
        <span className="flex-1" />
        {action}
      </div>
    </>
  );
}
