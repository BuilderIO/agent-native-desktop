import { hideWorkspaceApp } from "@agent-native/shell";
import { Link, useLocation } from "@tanstack/react-router";
import { useGT } from "gt-react";
import { PuzzleIcon } from "lucide-react";
import type { ReactElement, ReactNode } from "react";

import { SidebarMenu, SidebarMenuButton, SidebarMenuItem } from "../ui/sidebar";

export function ModsNavigation({
  renderTooltip,
  className,
}: {
  readonly renderTooltip?: (label: string, control: ReactElement) => ReactNode;
  /** The host rail's button look, when rendered there. */
  readonly className?: string;
}) {
  const gt = useGT();
  const active = useLocation({ select: (location) => location.pathname === "/mods" });
  const label = gt("Mod Store");

  if (renderTooltip) {
    return renderTooltip(
      label,
      <Link
        to="/mods"
        aria-label={label}
        aria-current={active ? "page" : undefined}
        onClick={() => hideWorkspaceApp()}
        className={className}
      >
        <PuzzleIcon aria-hidden="true" className="size-[17px]" />
      </Link>,
    );
  }

  return (
    <div className="shrink-0 px-2">
      <SidebarMenu>
        <SidebarMenuItem>
          <SidebarMenuButton
            render={<Link to="/mods" />}
            isActive={active}
            aria-current={active ? "page" : undefined}
            onClick={() => hideWorkspaceApp()}
          >
            <PuzzleIcon aria-hidden="true" />
            <span>{label}</span>
          </SidebarMenuButton>
        </SidebarMenuItem>
      </SidebarMenu>
    </div>
  );
}
