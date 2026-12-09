import {
  hideWorkspaceApp,
  SIDEBAR_SECTION_ADD_TRIGGER_CLASS,
  ShellIcon,
  SidebarSectionTitle,
} from "@agent-native/shell";
import { IconPlus } from "@tabler/icons-react";
import { useLocation, useNavigate } from "@tanstack/react-router";
import { T, useGT, useMessages } from "gt-react";
import { PuzzleIcon } from "lucide-react";
import type { ReactElement, ReactNode } from "react";

import { usePrimarySettings } from "../../hooks/useSettings";
import { STARTER_MODS } from "../onboarding/starterCatalog";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { modStatus } from "./modState";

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
  const label = gt("Plugins");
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

  return <ModsSection label={label} onOpen={open} />;
}

/** The sidebar's Mods section: the installed mods, and "+" for the Plugin Store. */
function ModsSection({ label, onOpen }: { readonly label: string; readonly onOpen: () => void }) {
  const gt = useGT();
  const m = useMessages();
  const enabledStarterMods = usePrimarySettings((s) => s.enabledStarterMods);
  const pausedStarterMods = usePrimarySettings((s) => s.pausedStarterMods);
  const state = { enabledStarterMods, pausedStarterMods };
  const installed = STARTER_MODS.filter((mod) => modStatus(state, mod.id) !== "available");
  return (
    <section aria-label={label} className="flex shrink-0 flex-col pb-2">
      <SidebarSectionTitle
        label={label}
        action={
          <Tooltip>
            <TooltipTrigger
              render={
                <button
                  type="button"
                  aria-label={gt("Plugin Store")}
                  className={SIDEBAR_SECTION_ADD_TRIGGER_CLASS}
                  onClick={onOpen}
                >
                  <ShellIcon icon={IconPlus} size={14} />
                </button>
              }
            />
            <TooltipPopup side="top">{gt("Plugin Store")}</TooltipPopup>
          </Tooltip>
        }
      />
      <div className="flex flex-col gap-px px-2">
        {installed.length === 0 ? (
          <p className="px-2.5 py-1.5 text-xs text-sidebar-muted-foreground">
            <T>No plugins installed yet.</T>
          </p>
        ) : (
          installed.map((mod) => (
            <button
              key={mod.id}
              type="button"
              onClick={onOpen}
              className="flex h-8 w-full cursor-pointer items-center gap-2.5 rounded-lg px-2.5 text-left text-ui text-sidebar-foreground hover:bg-sidebar-row-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
            >
              <PuzzleIcon aria-hidden="true" className="size-4 shrink-0 text-icon" />
              <span className="min-w-0 flex-1 truncate">{m(mod.title)}</span>
            </button>
          ))
        )}
      </div>
    </section>
  );
}
