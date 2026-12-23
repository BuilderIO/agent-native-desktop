import { useWorkspaceApp } from "@agent-native/shell";
import { useLocation } from "@tanstack/react-router";
import { useGT } from "gt-react";
import { BlocksIcon, LayoutGridIcon, SquarePenIcon } from "lucide-react";
import type { MouseEvent } from "react";
import { useNavigateToLauncher } from "~/hooks/useNavigateToLauncher";
import { threadSelection } from "~/launcherThreadTabs";
import { isLauncherIndex } from "~/lib/appLauncher";
import { SidebarMenu, SidebarMenuItem, SidebarMenuButton, useSidebar } from "../ui/sidebar";
import { selectLauncherPage, useLibrary } from "./library";

export function LauncherNavigation({ onNew }: { readonly onNew: (event: MouseEvent) => void }) {
  const gt = useGT();
  const home = useNavigateToLauncher();
  const { page: chosenPage, active } = useLibrary();
  const hash = useLocation({ select: (location) => location.hash });
  const page = hash === "store" || hash === "mods" ? hash : chosenPage;
  const workspaceApp = useWorkspaceApp();
  const index = useLocation({ select: isLauncherIndex });
  const { isMobile, setOpenMobile } = useSidebar();
  const destinations = [
    ["home", gt`My Apps`, LayoutGridIcon],
    ["store", gt`Apps & Mods`, BlocksIcon],
  ] as const;
  return (
    <div className="shrink-0 px-2 pt-1.5 pb-3">
      <SidebarMenu>
        <SidebarMenuItem>
          <SidebarMenuButton onClick={onNew} data-opens-chat="">
            <SquarePenIcon />
            <span>{gt`New chat`}</span>
          </SidebarMenuButton>
        </SidebarMenuItem>
        {destinations.map(([id, label, Icon]) => {
          const current =
            index && !active && !workspaceApp && (id === "home" ? page === id : page !== "home");
          return (
            <SidebarMenuItem key={id}>
              <SidebarMenuButton
                isActive={current}
                aria-current={current ? "page" : undefined}
                onClick={() => {
                  if (isMobile) setOpenMobile(false);
                  threadSelection.fromHome = id === "home" ? threadSelection.current : null;
                  selectLauncherPage(id);
                  void home();
                }}
              >
                <Icon />
                <span>{label}</span>
              </SidebarMenuButton>
            </SidebarMenuItem>
          );
        })}
      </SidebarMenu>
    </div>
  );
}
