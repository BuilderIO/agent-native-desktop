import { useGT } from "gt-react";
import { MessageCircleIcon } from "lucide-react";
import { Button } from "../ui/button";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";

export function ModChatLink({
  onClick,
  progress,
  showLabel,
}: {
  onClick: () => void;
  progress: boolean;
  showLabel?: boolean;
}) {
  const gt = useGT();
  const label = progress ? gt("View progress") : gt("View chat");
  if (showLabel)
    return (
      <button
        type="button"
        className="inline-flex h-7 min-w-0 cursor-pointer items-center rounded-md px-1 text-xs font-medium hover:underline focus-visible:inset-ring-2 focus-visible:inset-ring-current"
        onClick={onClick}
      >
        <span className="truncate">{label}</span>
      </button>
    );
  return (
    <Tooltip>
      <TooltipTrigger
        render={<Button variant="ghost" size="icon-sm" aria-label={label} onClick={onClick} />}
      >
        <MessageCircleIcon />
      </TooltipTrigger>
      <TooltipPopup>{label}</TooltipPopup>
    </Tooltip>
  );
}
