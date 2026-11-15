import { IconExternalLink } from "@tabler/icons-react";
import { LibraryIcon, SettingsIcon } from "./Icons.tsx";
import { ShortcutKeycaps } from "./ShortcutKeycaps.tsx";
import { Tooltip, TooltipTrigger, TooltipContent } from "./Tooltip.tsx";
export function BottomButton({
  icon,
  label,
  shortcut,
  external = false,
  onClick,
}: {
  icon: "library" | "settings";
  label: string;
  shortcut?: string;
  external?: boolean;
  onClick: () => void;
}) {
  const tooltipLabel = icon === "library" ? "Open library" : "Open settings";

  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button type="button" className="bottom-btn" onClick={onClick}>
          <span className="bottom-icon" aria-hidden="true">
            {icon === "library" ? <LibraryIcon /> : <SettingsIcon />}
          </span>
          <span className="bottom-label">{label}</span>
          {shortcut ? <ShortcutKeycaps shortcut={shortcut} /> : null}
          {external ? (
            <IconExternalLink className="bottom-external" size={16} stroke={1.75} aria-hidden />
          ) : null}
        </button>
      </TooltipTrigger>
      <TooltipContent side="left">{tooltipLabel}</TooltipContent>
    </Tooltip>
  );
}
