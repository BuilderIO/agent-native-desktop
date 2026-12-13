import { hasDesktopStore, setLauncherPreview } from "../../lib/appLauncher";
import { prepareLauncherHome } from "../../hooks/useNavigateToLauncher";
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
  const store = hasDesktopStore();
  function open() {
    if (!store) return hideWorkspaceApp();
    setLauncherPreview(true);
    prepareLauncherHome();
  }
  const target = store ? { to: "/" as const, hash: "mods", search: {} } : { to: "/mods" as const };

  if (renderTooltip) {
    return renderTooltip(
      label,
      <Link
        {...target}
        aria-label={label}
        aria-current={active ? "page" : undefined}
        onClick={open}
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
            render={<Link {...target} />}
            isActive={active}
            aria-current={active ? "page" : undefined}
            onClick={open}
          >
            <PuzzleIcon aria-hidden="true" />
            <span>{label}</span>
          </SidebarMenuButton>
        </SidebarMenuItem>
      </SidebarMenu>
    </div>
  );
}
