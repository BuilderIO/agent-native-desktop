import { hideWorkspaceApp } from "@agent-native/shell";
import { useLocation, useNavigate } from "@tanstack/react-router";
import { useGT } from "gt-react";
import { PuzzleIcon } from "lucide-react";
import type { ReactElement, ReactNode } from "react";

import { SidebarMenuButton } from "../ui/sidebar";

export function ModsNavigation({
  renderTooltip,
  className,
}: {
  readonly renderTooltip?: (label: string, control: ReactElement) => ReactNode;
  /** The host rail's button look, when rendered there. */
  readonly className?: string;
}) {
  const gt = useGT();
  const navigate = useNavigate();
  const active = useLocation({ select: (location) => location.pathname === "/mods" });
  const label = gt("Mods");
  const open = () => {
    hideWorkspaceApp();
    void navigate({ to: "/mods" });
  };

  if (renderTooltip) {
    return renderTooltip(
      label,
      <button
        type="button"
        aria-label={label}
        aria-current={active ? "page" : undefined}
        onClick={open}
        className={
          className ??
          "relative flex size-8 shrink-0 cursor-pointer items-center justify-center rounded-(--control-radius) text-sidebar-muted-foreground transition-colors hover:bg-sidebar-row-hover hover:text-sidebar-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring aria-[current=page]:bg-sidebar-row-active aria-[current=page]:text-sidebar-foreground [-webkit-app-region:no-drag]"
        }
      >
        <PuzzleIcon aria-hidden="true" className="size-[17px]" />
      </button>,
    );
  }

  return (
    <div className="shrink-0 px-2 pb-1">
      <SidebarMenuButton
        isActive={active}
        aria-current={active ? "page" : undefined}
        onClick={open}
      >
        <PuzzleIcon aria-hidden="true" />
        <span>{label}</span>
      </SidebarMenuButton>
    </div>
  );
}
